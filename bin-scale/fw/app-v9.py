# Bin scale app (runs as app.py under the main.py loader): count over Bluetooth, power modes,
# setup state, Wi-Fi settings, and software updates over Bluetooth or Wi-Fi (no USB needed).
VERSION = 9
#
# Count characteristic (read/notify): <H count><B flags><H mode seconds><H software version>
#   flags bit0 = needs setup (never zeroed + given a part weight), bit1 = Wi-Fi saved, bit2 = Wi-Fi test OK
#   mode 0 = always on (plugged in), 30 / 60 / 180 / 300 = battery, check every N seconds
# Command characteristic (write):
#   Z = zero now (bin empty), U<n> = learn per-part weight from n parts,
#   K<unit>,<box>,<per> = set the part weight (and box weight / parts per box, 0 = no boxes)
#     straight from a saved product, in this scale's raw counts (v7, product switching),
#   P<sec> = power mode (0, 30, 60, 180, 300)
#   W<name>\0<password> = add/update a Wi-Fi network + test it (several kept: big shop, several
#     networks; it joins the strongest one it knows). W-<name> = forget one, "W" alone = forget all
#   S = scan for Wi-Fi networks; the list (JSON) goes out on the scan characteristic (notify)
#   Fb<size>,<sha256 hex>,<version>,<signature hex> / Fd<bytes> / Fe = new app.py over Bluetooth
#   G = check for an update over Wi-Fi now (also runs by itself once a day when plugged in)
#   N<name> = friendly name for this scale ("N" alone = clear)
#   R<64 hex> = Wi-Fi report key (v9, 12-09): plugged in + Wi-Fi + key = the count goes to JobHub
#     by itself (on change, and every 5 min), signed HMAC-SHA256(key, "id|count|seq"). "R" alone = off
#   Every update must be SIGNED with Andrew's private key (sigcheck.py, PUBKEY below) and be a
#   newer version, or the scale refuses it. Info characteristic (read): JSON id/name/version.
#   The loader (main.py) rolls back to the old app if the new one crashes 3 boots in a row.
# Battery modes deep-sleep between checks. Bluetooth only turns on when:
#   - the count changed (stays on CHANGE_AWAKE s so phones nearby pick it up)
#   - a short "listen" window so the app can deliver queued commands
#     (at most every LISTEN_EVERY s: listening is the biggest battery cost)
#   - not set up yet: a "needs setup" ping every SETUP_PING_EVERY s
# Power-up (plug in / battery connect / BOOT button held on a wake) always gives a
# setup window: SETUP_WINDOW s, or FIRST_SETUP_WINDOW s if never set up.
import bluetooth, struct, time, json, machine, os, hashlib, binascii
import sigcheck
from machine import Pin

SVC_UUID = bluetooth.UUID("6b1e0001-3c4a-4f0e-9a51-1b2c3d4e5f60")
COUNT_UUID = bluetooth.UUID("6b1e0002-3c4a-4f0e-9a51-1b2c3d4e5f60")
CMD_UUID = bluetooth.UUID("6b1e0003-3c4a-4f0e-9a51-1b2c3d4e5f60")
UID = binascii.hexlify(machine.unique_id()).decode()        # factory MAC, different on every chip
NAME = ("BinScale-" + UID[-4:].upper()).encode()            # e.g. BinScale-C058, no naming by hand
INFO_UUID = bluetooth.UUID("6b1e0004-3c4a-4f0e-9a51-1b2c3d4e5f60")
PUBKEY = binascii.unhexlify("20f991f972b74aa0b905f549d3a82e15b09698e109bde3fa2a1f8b1b2191b1760b0c7d2caf29dcc9955997e308f12d8118d2f88f332e4a073a9f257643e3c4b6")
UPDATE_URL = "https://achyboy.github.io/links/bin-scale/fw/manifest.json"
UPDATE_EVERY = 24 * 3600
REPORT_URL = "https://api.jobhubgo.com/api/bin-scales/report"
REPORT_EVERY = 300      # heartbeat even when the count holds
REPORT_SETTLE = 3000    # ms the count must hold before a change goes out (parts still landing)
REPORT_RETRY = 60000    # ms to wait after a failed join/post
FIRST_CHECK = 180 + int(UID[-4:], 16) % 3600   # spread 100 scales over an hour after power-up
CAL_FILE = "cal.json"
# 12-08: his plugged-in scale went silent overnight until he power-cycled it (froze). Watchdog:
# if the main loop stops feeding it for 2 minutes, the chip restarts itself. 2 min covers a
# Wi-Fi join (12 s per network) + the update download; web requests also time out at 20 s.
WDT_MS = 120000
HTTP_TIMEOUT = 20
MODES = (0, 30, 60, 180, 300)
SETUP_WINDOW = 120
FIRST_SETUP_WINDOW = 600
CHANGE_AWAKE = 20
LISTEN_S = 1.5
LISTEN_EVERY = 300      # 12-02: a listen costs ~as much as 10 checks, so at most every 5 min
SETUP_PING_EVERY = 60
SETUP_PING_S = 5
HANG_UP_IDLE = 4        # battery wake: hang up this long after connect/last command (phone needs ~1-2 s to find the command slot)
COMMAND_GRACE = 30      # setup window: stay this much longer after each command

SCK, DOUT = 1, 2
Pin(SCK, Pin.OUT, value=0, hold=False)   # release the deep-sleep hold, HX711 wakes up
from hx711 import HX711
hx = HX711(dout=DOUT, sck=SCK)
boot_btn = Pin(0, Pin.IN, Pin.PULL_UP)
rtc = machine.RTC()

# ---------------------------------------------------------------- saved state
def load_cal():
    try:
        with open(CAL_FILE) as f:
            c = json.load(f)
        c.setdefault("set", c.get("zero") is not None and c.get("unit") is not None)  # old file = set up
    except Exception:
        c = {"zero": None, "unit": None, "set": False}
    c.setdefault("mode", 0)
    return c

def has(p):
    try:
        os.stat(p)
        return True
    except OSError:
        return False

def mark_good():
    # this app got far enough to work: stop the loader's rollback countdown
    if has("trial"):
        os.remove("trial")
        print("new app OK")

def save_cal():
    with open(CAL_FILE, "w") as f:
        json.dump(cal, f)

cal = load_cal()
if cal.get("rkey"):
    cal["boot"] = cal.get("boot", 0) + 1     # report seq = boot * 100000 + n: never repeats
    save_cal()
rseq = 0
acks = []          # Wi-Fi commands done, told to the server on the next report
fast = False       # server has setup steps going: report every few seconds
report_now = False
last_net = 0
WIFI_CMDS = (b"Z", b"U", b"B", b"K", b"N", b"G")   # setup over Wi-Fi: never keys, Wi-Fi or firmware chunks

# RTC memory survives deep sleep: last count sent, last listen time, last setup ping
def load_rtc():
    m = rtc.memory()
    if len(m) == 12:
        return list(struct.unpack("<iii", m))
    return [-1, 0, 0]

def save_rtc():
    rtc.memory(struct.pack("<iii", *st))

st = load_rtc()

# ---------------------------------------------------------------- weighing
def read_count():
    hx.raw()                                # first reading after power-up is stale
    raw = hx.average(3)
    if raw is None:
        print("scale not answering")
        return None
    global last_net
    if cal["zero"] is not None:
        last_net = int(raw - cal["zero"])
    if cal["zero"] is None or not cal["unit"]:
        return 0
    return parts_from(raw - cal["zero"])

def parts_from(net):
    """Parts on the scale. With boxes set (cal box = one empty box, per = parts per box), the
    cardboard is taken off: n parts sit in ceil(n/per) boxes, so try each box count and keep
    the one that fits the weight best. An empty box left on reads as about one part."""
    u = cal["unit"]
    box, per = cal.get("box") or 0, cal.get("per") or 0
    if not box or not per:
        return max(0, round(net / u))
    # exact fit: n parts in ceil(n/per) boxes. Also allow ONE extra empty box, but only when it
    # fits clearly better (an empty box weighs about one part, so normally it reads as +1).
    best, err = max(0, round(net / u)), abs(net) + 1e9
    b = 0
    while b * box <= net + u and b < 40:
        n = max(0, round((net - b * box) / u))
        need = (n + per - 1) // per
        if b == need or b == need + 1:
            e = abs(net - b * box - n * u) + (u / 4 if b == need + 1 else 0)
            if e < err:
                best, err = n, e
        b += 1
    return best

upd = None          # Bluetooth update in progress
restart = False

def signed_ok(version, sha_hex, sig_hex):
    if version <= VERSION:
        print("update refused: v%d is not newer than v%d" % (version, VERSION))
        return False
    msg = b"binscale-app" + struct.pack(">H", version) + binascii.unhexlify(sha_hex)
    ok = sigcheck.verify(PUBKEY, hashlib.sha256(msg).digest(), binascii.unhexlify(sig_hex))
    if not ok:
        print("update refused: bad signature")
    return ok

def install(path, sha):
    # check the new file, keep the old one for rollback, restart into the new one
    global restart
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(512)
            if not b:
                break
            h.update(b)
    if binascii.hexlify(h.digest()).decode() != sha:
        os.remove(path)
        print("update FAILED check, kept old app")
        return False
    if has("app_old.py"):
        os.remove("app_old.py")
    os.rename("app.py", "app_old.py")
    os.rename(path, "app.py")
    with open("trial", "w") as f:
        f.write("0")
    print("update installed, restarting")
    restart = True
    return True

def load_nets():
    try:
        with open("wifi.json") as f:
            w = json.load(f)
    except Exception:
        return []
    if "ssid" in w:                                   # v4 file: one network
        return [{"ssid": w["ssid"], "pw": w["pw"]}]
    return w.get("nets", [])

def save_nets(nets):
    if nets:
        with open("wifi.json", "w") as f:
            json.dump({"nets": nets}, f)
    elif has("wifi.json"):
        os.remove("wifi.json")

def wifi_scan(sta):
    seen = {}
    for n in sta.scan():
        name = n[0].decode("utf-8", "ignore")
        if name and (name not in seen or n[3] > seen[name][0]):
            seen[name] = (n[3], n[4] != 0)           # strongest signal, locked?
    return sorted(([k, v[0], v[1]] for k, v in seen.items()), key=lambda x: -x[1])

def wifi_test():
    """Join the strongest saved network that is in range. True = connected."""
    import network
    nets = load_nets()
    if not nets:
        return False
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    try:
        known = {n["ssid"]: n["pw"] for n in nets}
        try:
            order = [x[0] for x in wifi_scan(sta) if x[0] in known]
        except Exception:
            order = list(known)
        for name in order:
            sta.connect(name, known[name])
            t = time.ticks_ms()
            while not sta.isconnected() and time.ticks_diff(time.ticks_ms(), t) < 12000:
                feed()
                time.sleep_ms(200)
            if sta.isconnected():
                print("wifi joined", name)
                return True
            sta.disconnect()
        return False
    finally:
        if not cal.get("keep_wifi"):
            sta.active(False)

def scan_cmd():
    import network
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    try:
        lst = wifi_scan(sta)[:12]
    finally:
        sta.active(False)
    out = json.dumps(lst)
    while len(out) > 480:
        lst = lst[:-1]
        out = json.dumps(lst)
    if ble:
        ble.gatts_write(scan_handle, out)
        for c in list(conns):
            try:
                ble.gatts_notify(c, scan_handle)
            except OSError:
                pass
    print("scan", len(lst))

def wifi_update():
    """Signed update over Wi-Fi: read the manifest, check signature + version, download, check, install."""
    import network
    if not has("wifi.json") or not wifi_test_keep():
        print("no Wi-Fi for update check")
        return
    try:
        try:
            import requests
        except ImportError:
            import urequests as requests
        feed()
        r = requests.get(UPDATE_URL + "?id=" + UID, timeout=HTTP_TIMEOUT)
        m = r.json() if r.status_code == 200 else None
        r.close()
        if not m:
            print("update check: no manifest")
            return
        if m["version"] <= VERSION:
            print("update check: up to date (v%d)" % VERSION)
            return
        if not signed_ok(m["version"], m["sha256"], m["sig"]):
            return
        feed()
        r = requests.get(UPDATE_URL.rsplit("/", 1)[0] + "/" + m["file"], timeout=HTTP_TIMEOUT)
        ok = r.status_code == 200 and len(r.content) == m["size"]
        if ok:
            with open("app_new.py", "wb") as f:
                f.write(r.content)
        r.close()
        if ok:
            install("app_new.py", m["sha256"])
        else:
            print("update download failed")
    except Exception as e:
        print("update check error", e)
    finally:
        network.WLAN(network.STA_IF).active(False)

def wifi_test_keep():
    cal["keep_wifi"] = True
    try:
        return wifi_test()
    finally:
        cal["keep_wifi"] = False

def hmac_hex(key, msg):
    if len(key) > 64:
        key = hashlib.sha256(key).digest()
    key = key + b"\0" * (64 - len(key))
    inner = hashlib.sha256(bytes(b ^ 0x36 for b in key) + msg).digest()
    return binascii.hexlify(hashlib.sha256(bytes(b ^ 0x5C for b in key) + inner).digest()).decode()

def report(n):
    """Send the count to JobHub over Wi-Fi (plugged in). True = the server took it."""
    global rseq
    import network
    sta = network.WLAN(network.STA_IF)
    if not (sta.active() and sta.isconnected()):
        if not wifi_test_keep():
            print("report: no Wi-Fi")
            return False
    global acks, fast, report_now
    rseq += 1
    seq = cal.get("boot", 0) * 10000000 + rseq
    key = binascii.unhexlify(cal["rkey"])
    done = acks[:]
    p = json.dumps({"chip": UID, "count": n, "seq": seq, "v": VERSION, "acks": done,
                    "i": {"name": cal.get("label", ""), "u": int(cal.get("unit") or 0), "bx": int(cal.get("box") or 0),
                          "per": cal.get("per", 0), "zero": cal["zero"] is not None, "net": last_net}})
    body = json.dumps({"p": p, "sig": hmac_hex(key, p.encode())})
    try:
        try:
            import requests
        except ImportError:
            import urequests as requests
        feed()
        r = requests.post(REPORT_URL, data=body, headers={"Content-Type": "application/json"}, timeout=HTTP_TIMEOUT)
        code = r.status_code
        print("report", n, code)
        reply = None
        if code == 200:
            try:
                reply = r.json()
            except Exception:
                reply = None
        r.close()
        if code == 409:                     # server already saw a higher number: jump ahead
            cal["boot"] = cal.get("boot", 0) + 1
            rseq = 0
            save_cal()
        if code != 200:
            return False
        acks = [x for x in acks if x not in done]
        # the answer is signed with the same key and names our seq, so nobody else can send us steps
        if reply and reply.get("p") and reply.get("sig") == hmac_hex(key, reply["p"].encode()):
            q = json.loads(reply["p"])
            if q.get("seq") == seq:
                fast = bool(q.get("fast"))
                for c in q.get("cmds") or []:
                    cmd = c.get("c", "").encode()
                    if cmd[:1] in WIFI_CMDS:
                        print("wifi command", cmd[:40])
                        run_cmd(cmd)
                    acks.append(c.get("id"))
                    report_now = True
        return True
    except Exception as e:
        print("report error", e)
        return False

def run_cmd(c):
    global upd
    if c[:2] == b"Fb":
        size, sha, ver, sig = c[2:].decode().split(",")
        if not signed_ok(int(ver), sha, sig):
            upd = None
            return
        upd = {"f": open("app_new.py", "wb"), "size": int(size), "sha": sha, "n": 0}
        print("update start v" + ver, size)
        return
    if c[:2] == b"Fd":
        if upd and upd["n"] + len(c) - 2 <= upd["size"]:
            upd["f"].write(c[2:])
            upd["n"] += len(c) - 2
        return
    if c[:2] == b"Fe":
        if upd:
            upd["f"].close()
            ok = upd["n"] == upd["size"] and install("app_new.py", upd["sha"])
            if not ok and has("app_new.py"):
                os.remove("app_new.py")
            upd = None
        return
    if c[:1] == b"G":
        wifi_update()
        return
    if c[:1] == b"N":
        cal["label"] = c[1:].decode()[:100]
        save_cal()
        if ble:
            ble.gatts_write(info_handle, info())
        return
    if c[:1] == b"S":
        scan_cmd()
        return
    if c[:1] == b"R":
        k = c[1:].decode()
        if len(k) == 64:
            cal["rkey"] = k
            cal["boot"] = cal.get("boot", 0) + 1
        else:
            cal.pop("rkey", None)
        save_cal()
        if ble:
            ble.gatts_write(info_handle, info())
        return
    if c[:1] == b"W":
        nets = load_nets()
        if c[1:2] == b"-":
            name = c[2:].decode()
            nets = [n for n in nets if n["ssid"] != name]
        elif len(c) > 1:
            name, pw = c[1:].split(b"\0", 1)
            name = name.decode()
            nets = [n for n in nets if n["ssid"] != name] + [{"ssid": name, "pw": pw.decode()}]
        else:
            nets = []
        save_nets(nets[-8:])
        cal["wifi_ok"] = wifi_test() if nets else False
        print("wifi test", cal["wifi_ok"])
        save_cal()
        if ble:
            ble.gatts_write(info_handle, info())
        return
    if c[:1] == b"Z":
        z = hx.average(15)
        if z is not None:
            cal["zero"] = z
            print("zeroed", int(z))
    elif c[:1] == b"U":
        n = int(c[1:] or b"1")
        z = hx.average(15)
        if z is not None and cal["zero"] is not None:
            net = z - cal["zero"]
            if n > 0 and net > 1000:
                cal["unit"] = net / n
                cal["set"] = True
                print("unit", int(cal["unit"]), "from", n, "parts")
        if ble:
            ble.gatts_write(info_handle, info())
    elif c[:1] == b"K":
        try:
            u, bx, per = [float(x) for x in c[1:].decode().split(",")]
        except Exception:
            u = 0
        if u > 10:
            cal["unit"] = u
            cal["box"], cal["per"] = (bx, int(per)) if bx > 0 and per > 0 else (0, 0)
            if cal["zero"] is not None:
                cal["set"] = True
            print("product weights", int(u), int(cal["box"]), cal["per"])
        if ble:
            ble.gatts_write(info_handle, info())
    elif c[:1] == b"B":
        per = int(c[1:] or b"10")       # B10 = one EMPTY box is on now, 10 parts per box; B0 = off
        if per <= 0:
            cal["box"] = cal["per"] = 0
            print("boxes off")
        else:
            z = hx.average(15)
            if z is not None and cal["zero"] is not None and z - cal["zero"] > 0:
                cal["box"] = z - cal["zero"]
                cal["per"] = per
                print("box", int(cal["box"]), "per", per)
        if ble:
            ble.gatts_write(info_handle, info())
    elif c[:1] == b"P":
        m = int(c[1:] or b"0")
        if m in MODES:
            cal["mode"] = m
            print("mode", m)
    save_cal()

# ---------------------------------------------------------------- bluetooth
ble = None
count_handle = cmd_handle = info_handle = scan_handle = None
SCAN_UUID = bluetooth.UUID("6b1e0005-3c4a-4f0e-9a51-1b2c3d4e5f60")

def info():
    return json.dumps({"id": UID, "name": cal.get("label", ""), "v": VERSION,
                       "nets": [n["ssid"] for n in load_nets()],
                       "box": cal.get("per", 0) if cal.get("box") else 0,
                       "u": int(cal.get("unit") or 0), "bx": int(cal.get("box") or 0),
                       "rk": 1 if cal.get("rkey") else 0})
conns = set()
pending = []
count = 0

def flags():
    return (0 if cal["set"] else 1) | (2 if has("wifi.json") else 0) | (4 if cal.get("wifi_ok") else 0)

def value():
    return struct.pack("<HBHH", count, flags(), cal["mode"], VERSION)

def adv_data():
    u = bytes(SVC_UUID)
    md = struct.pack("<HHB", 0xFFFF, count, flags())
    return bytes((2, 0x01, 0x06)) + bytes((len(u) + 1, 0x07)) + u + bytes((len(md) + 1, 0xFF)) + md

def advertise():
    ble.gap_advertise(250_000, adv_data=adv_data(), resp_data=bytes((len(NAME) + 1, 0x09)) + NAME,
                      connectable=True)

last_act = 0
def irq(event, data):
    global last_act
    if event == 1:
        conns.add(data[0])
        last_act = time.ticks_ms()
        if len(conns) < 3:                  # keep advertising: a 2nd phone (or the Mac) can join
            try:
                advertise()
            except Exception:
                pass
    elif event == 2:
        conns.discard(data[0])
        try:
            advertise()
        except Exception:
            pass
    elif event == 3 and data[1] == cmd_handle:
        pending.append(bytes(ble.gatts_read(cmd_handle)))

def ble_on():
    global ble, count_handle, cmd_handle, info_handle, scan_handle
    ble = bluetooth.BLE()
    ble.active(True)
    ble.config(gap_name=NAME, mtu=256)
    ((count_handle, cmd_handle, info_handle, scan_handle),) = ble.gatts_register_services(
        ((SVC_UUID, ((COUNT_UUID, bluetooth.FLAG_READ | bluetooth.FLAG_NOTIFY),
                     (CMD_UUID, bluetooth.FLAG_WRITE),
                     (INFO_UUID, bluetooth.FLAG_READ),
                     (SCAN_UUID, bluetooth.FLAG_READ | bluetooth.FLAG_NOTIFY))),))
    ble.gatts_set_buffer(info_handle, 512)
    ble.gatts_set_buffer(scan_handle, 512)
    ble.gatts_write(info_handle, info())
    ble.gatts_set_buffer(cmd_handle, 256)
    ble.irq(irq)
    ble.gatts_write(count_handle, value())
    advertise()

def publish():
    ble.gatts_write(count_handle, value())
    for c in list(conns):
        try:
            ble.gatts_notify(c, count_handle)
        except OSError:
            pass
    if not conns:
        advertise()

def ble_off():
    for c in list(conns):
        try:
            ble.gap_disconnect(c)
        except OSError:
            pass
    time.sleep_ms(200)
    ble.active(False)

def awake(seconds, battery_wake):
    """Bluetooth on for `seconds` (None = forever while mode is 0). Returns when it is
    time to sleep."""
    global count, report_now
    ble_on()
    mark_good()
    end = None if seconds is None else time.ticks_add(time.ticks_ms(), int(seconds * 1000))
    last_cmd = time.ticks_ms()
    last_print = 0
    next_check = time.ticks_add(time.ticks_ms(), FIRST_CHECK * 1000)
    sent = -1                               # last count the server took
    changed_at = sent_at = time.ticks_ms()
    retry_at = time.ticks_add(time.ticks_ms(), 5000)
    while True:
        feed()
        while pending:
            c = pending.pop(0)
            if c[:1] != b"F":
                print("command", c[:40])
            run_cmd(c)
            last_cmd = time.ticks_ms()
            extra = HANG_UP_IDLE if battery_wake else COMMAND_GRACE
            if end is not None:
                cand = time.ticks_add(last_cmd, extra * 1000)
                if time.ticks_diff(cand, end) > 0:
                    end = cand
            if c[:1] != b"F":
                publish()
        if restart:
            time.sleep_ms(300)              # let the last write answer go out
            ble_off()
            machine.reset()
        if cal["mode"] == 0 and has("wifi.json") and time.ticks_diff(time.ticks_ms(), next_check) >= 0:
            next_check = time.ticks_add(time.ticks_ms(), UPDATE_EVERY * 1000)
            wifi_update()
        c = read_count()
        if c is not None and c != count:
            count = c
            changed_at = time.ticks_ms()
            publish()
        now = time.ticks_ms()
        every = 3000 if fast else REPORT_EVERY * 1000           # fast while setup steps are going
        if cal["mode"] == 0 and cal.get("rkey") and has("wifi.json") and time.ticks_diff(now, retry_at) >= 0 \
                and (report_now or (count != sent and time.ticks_diff(now, changed_at) >= REPORT_SETTLE) or
                     time.ticks_diff(now, sent_at) >= every):
            report_now = False
            n = count
            if report(n):
                sent, sent_at = n, time.ticks_ms()
                retry_at = time.ticks_add(sent_at, 1000 if fast or report_now else 5000)
            else:
                retry_at = time.ticks_add(time.ticks_ms(), REPORT_RETRY)
        if cal["mode"] == 0:
            end = None                      # plugged in: never sleep
        elif end is None:                   # just switched to battery: stay a bit so it can be undone
            end = time.ticks_add(time.ticks_ms(), (HANG_UP_IDLE if battery_wake else COMMAND_GRACE) * 1000)
        now = time.ticks_ms()
        if time.ticks_diff(now, last_print) > 2000:
            print("count %d %s mode %d set %s" % (count, "connected" if conns else "advertising",
                                                  cal["mode"], cal["set"]))
            last_print = now
        idle = min(time.ticks_diff(now, last_cmd), time.ticks_diff(now, last_act))
        if cal["mode"] and battery_wake and conns and idle >= HANG_UP_IDLE * 1000 and time.ticks_diff(now, last_act) < 60000:
            break                           # a phone connected and has the count: done early
        if end is not None and time.ticks_diff(now, end) >= 0:
            if not (battery_wake and conns and idle < HANG_UP_IDLE * 1000):
                break
        time.sleep_ms(300)
    ble_off()

def sleep():
    mark_good()
    if cal["mode"] == 0:                    # switched to always on during a battery wake:
        print("always on: restarting")      # restart = power-up path, stays awake (deepsleep(0) wakes at once = boot loop)
        time.sleep_ms(50)
        machine.reset()
    st[0] = count
    save_rtc()
    Pin(SCK, Pin.OUT, value=1, hold=True)   # clock held high = HX711 powered down
    print("sleeping", cal["mode"], "s")
    time.sleep_ms(50)
    machine.deepsleep(cal["mode"] * 1000)

# ---------------------------------------------------------------- main
wdt = machine.WDT(timeout=WDT_MS)
def feed():
    wdt.feed()
woke = machine.reset_cause() == machine.DEEPSLEEP_RESET and boot_btn.value() == 1
if not woke:
    # power-up: setup window (forever if plugged-in mode)
    c = read_count()
    count = c if c is not None else 0
    awake(None if cal["mode"] == 0 else (SETUP_WINDOW if cal["set"] else FIRST_SETUP_WINDOW), False)
    now = time.time()
    st[1] = st[2] = now
    sleep()
else:
    now = time.time()
    c = read_count()
    count = c if c is not None else max(st[0], 0)
    secs = 0
    if c is not None and c != st[0]:
        secs = CHANGE_AWAKE
    if not cal["set"] and now - st[2] >= SETUP_PING_EVERY:
        secs = max(secs, SETUP_PING_S)
        st[2] = now
    if now - st[1] >= max(LISTEN_EVERY, cal["mode"]):
        secs = max(secs, LISTEN_S)
        st[1] = now
    if secs:
        awake(secs, True)
    sleep()
