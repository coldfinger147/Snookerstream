// Einrichtung aus SnookerCloud: config.json lesen und ändern, ohne SSH/PowerShell.
// Nur die Felder unten sind änderbar, jedes mit Prüfung. Zugangsdaten (YouTube, Verwaltungsschlüssel)
// werden nie ausgegeben, das Kamera-Passwort nur als „gesetzt“.
import fs from "fs";
import path from "path";

export const FILTER = {
    neutral: { contrast: 1.0, brightness: 0.01, saturation: 1.0, unsharpLumaX: 5, unsharpLumaY: 5, unsharpLumaAmount: 0.0, unsharpChromaX: 5, unsharpChromaY: 5, unsharpChromaAmount: 0.0 },
    natuerlich: { contrast: 1.08, brightness: 0.02, saturation: 1.1, unsharpLumaX: 5, unsharpLumaY: 5, unsharpLumaAmount: 1.0, unsharpChromaX: 5, unsharpChromaY: 5, unsharpChromaAmount: 1.0 },
    snooker: { contrast: 1.12, brightness: 0.01, saturation: 1.15, unsharpLumaX: 7, unsharpLumaY: 7, unsharpLumaAmount: 1.5, unsharpChromaX: 7, unsharpChromaY: 7, unsharpChromaAmount: 1.0 },
    schaerfe: { contrast: 1.15, brightness: 0.02, saturation: 1.2, unsharpLumaX: 9, unsharpLumaY: 9, unsharpLumaAmount: 2.0, unsharpChromaX: 7, unsharpChromaY: 7, unsharpChromaAmount: 1.5 },
};
export const AUFLOESUNG = { "1080p": [1920, 1080], "1440p": [2560, 1440] };
export const ECKEN = ["oben-links", "oben-rechts", "unten-links", "unten-rechts"];
const LOGO1 = "./logo-grau.png";
const LOGO2 = "./logo-snookercloud.png";

export class EinrichtungsFehler extends Error {}
const fehler = (m) => {
    throw new EinrichtungsFehler(m);
};

const zahl = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) fehler(`${name}: bitte eine Zahl von ${min} bis ${max}.`);
    return n;
};
const ganz = (v, min, max, name) => Math.round(zahl(v, min, max, name));
const url = (v, name, nurHttps = false) => {
    const s = String(v ?? "").trim();
    if (!s) return "";
    let u;
    try {
        u = new URL(s);
    } catch {
        fehler(`${name}: keine gültige Adresse.`);
    }
    if (!(u.protocol === "https:" || (!nurHttps && u.protocol === "http:"))) fehler(`${name}: muss mit ${nurHttps ? "https://" : "http:// oder https://"} beginnen.`);
    if (s.length > 500) fehler(`${name}: zu lang.`);
    return s;
};
const ipv4 = (v) => {
    const s = String(v ?? "").trim();
    if (!/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) || s.split(".").some((x) => Number(x) > 255)) fehler("Kamera-Adresse: bitte eine IP wie 192.168.178.203.");
    return s;
};

function filterName(f) {
    if (!f) return "neutral";
    for (const [name, werte] of Object.entries(FILTER)) if (Object.keys(werte).every((k) => Number(f[k]) === werte[k])) return name;
    return "eigene";
}

function kameraHost(roh) {
    if (roh.cameraIp) return roh.cameraIp;
    if (roh.camera?.host) return roh.camera.host;
    try {
        return new URL(roh.cameraUrl).hostname;
    } catch {
        return "";
    }
}

/** Aktuelle Einstellungen für SnookerCloud (ohne Geheimnisse). */
export function lesen(roh) {
    const q = roh.streamQuality || {};
    const aufl = Object.entries(AUFLOESUNG).find(([, [w, h]]) => w === q.width && h === q.height)?.[0] || (q.width ? `${q.width}x${q.height}` : "1080p");
    let passwort = !!roh.cameraPassword || !!roh.camera?.password;
    try {
        if (new URL(roh.cameraUrl).searchParams.get("password")) passwort = true;
    } catch {}
    return {
        tisch: String(roh.snookerCloud?.tisch || roh.tableNum || "").trim(),
        liveScoreUrl: roh.liveScoreUrl || "",
        abruf: roh.snookerCloud?.url && roh.snookerCloud?.token ? { url: roh.snookerCloud.url, sekunden: roh.snookerCloud.sekunden || 5, tokenGesetzt: true } : null,
        logo: roh.logoPath ? roh.logoPosition || "oben-links" : "aus",
        logo2: roh.logo2Path ? roh.logo2Position || "oben-links" : "aus",
        logoHoehe: roh.logoHoehe ?? 120,
        logoRand: roh.logoRand ?? 30,
        tischSchild: roh.tischSchild !== false,
        tischSchildText: roh.tischSchildText || "",
        overlayScale: roh.overlayScale ?? 1,
        aufloesung: aufl,
        bitrate: q.bitrate ?? 5000,
        fps: q.fps ?? 16,
        filter: filterName(roh.videoFilters),
        kameraIp: kameraHost(roh),
        kameraPasswortGesetzt: passwort,
    };
}

/** Tischnummer in liveScoreUrl (&tisch=3) setzen. */
function tischInUrl(s, nr) {
    try {
        const u = new URL(s);
        if (!u.searchParams.has("tisch")) return s;
        u.searchParams.set("tisch", String(nr));
        return u.toString();
    } catch {
        return s;
    }
}

/** Kamera-Adresse bzw. Passwort in cameraUrl, camera und cameraIp/cameraPassword gleichziehen. */
function kameraSetzen(roh, { ip, passwort }) {
    if (ip !== undefined) {
        roh.cameraIp = ip;
        if (roh.camera && typeof roh.camera === "object") roh.camera.host = ip;
    }
    if (passwort !== undefined) {
        roh.cameraPassword = passwort;
        if (roh.camera && typeof roh.camera === "object") roh.camera.password = passwort;
    }
    if (roh.cameraUrl) {
        try {
            const u = new URL(roh.cameraUrl);
            if (ip !== undefined) u.hostname = ip;
            if (passwort !== undefined && u.searchParams.has("password")) u.searchParams.set("password", passwort);
            roh.cameraUrl = u.toString();
        } catch {}
    }
}

/**
 * Änderungen aus SnookerCloud auf die rohe config.json anwenden. Nur angegebene Felder ändern sich.
 * Gibt die neue Konfiguration zurück (die alte bleibt unverändert).
 */
export function anwenden(alt, b) {
    if (!b || typeof b !== "object") fehler("Keine Einstellungen übergeben.");
    const roh = JSON.parse(JSON.stringify(alt));
    if (b.tisch !== undefined) {
        const nr = ganz(b.tisch, 1, 99, "Tisch");
        roh.tableNum = String(nr);
        if (roh.snookerCloud && typeof roh.snookerCloud === "object") roh.snookerCloud.tisch = nr;
        if (roh.liveScoreUrl && b.liveScoreUrl === undefined) roh.liveScoreUrl = tischInUrl(roh.liveScoreUrl, nr);
    }
    if (b.liveScoreUrl !== undefined) {
        const s = url(b.liveScoreUrl, "Overlay-Link");
        if (!s) fehler("Overlay-Link: darf nicht leer sein.");
        roh.liveScoreUrl = s;
    }
    if (b.abruf !== undefined) {
        if (b.abruf === null || b.abruf === false) delete roh.snookerCloud;
        else {
            const a = b.abruf;
            const basis = url(a.url, "SnookerCloud-Adresse", true);
            if (!basis) fehler("SnookerCloud-Adresse fehlt.");
            const token = a.token !== undefined ? String(a.token).trim() : roh.snookerCloud?.token;
            if (!token || !/^[A-Za-z0-9_-]{8,100}$/.test(token)) fehler("TV-Schlüssel fehlt oder ist ungültig.");
            roh.snookerCloud = {
                url: basis.replace(/\/+$/, ""),
                token,
                tisch: Number(roh.tableNum) || roh.snookerCloud?.tisch || 1,
                sekunden: a.sekunden !== undefined ? ganz(a.sekunden, 3, 60, "Abfrage alle … Sekunden") : roh.snookerCloud?.sekunden || 5,
            };
        }
    }
    for (const [feld, pfadFeld, posFeld, standard] of [["logo", "logoPath", "logoPosition", LOGO1], ["logo2", "logo2Path", "logo2Position", LOGO2]]) {
        if (b[feld] === undefined) continue;
        if (b[feld] === "aus") {
            delete roh[pfadFeld];
            continue;
        }
        if (!ECKEN.includes(b[feld])) fehler(`Logo-Ecke: ${ECKEN.join(", ")} oder aus.`);
        roh[posFeld] = b[feld];
        if (!roh[pfadFeld]) roh[pfadFeld] = standard;
    }
    if (b.logoHoehe !== undefined) roh.logoHoehe = ganz(b.logoHoehe, 40, 400, "Logo-Höhe");
    if (b.logoRand !== undefined) roh.logoRand = ganz(b.logoRand, 0, 200, "Logo-Rand");
    if (b.tischSchild !== undefined) roh.tischSchild = !!b.tischSchild;
    if (b.tischSchildText !== undefined) {
        const t = String(b.tischSchildText).trim();
        if (t.length > 30) fehler("Text auf dem Tischschild: höchstens 30 Zeichen.");
        roh.tischSchildText = t;
    }
    if (b.overlayScale !== undefined) roh.overlayScale = Math.round(zahl(b.overlayScale, 0.5, 1, "Breite der Score-Leiste") * 100) / 100;
    if (b.aufloesung !== undefined || b.bitrate !== undefined || b.fps !== undefined) {
        const q = { width: 1920, height: 1080, bitrate: 5000, maxrate: 5000, bufsize: 7500, fps: 16, audioBitrate: 128, ...(roh.streamQuality || {}) };
        if (b.aufloesung !== undefined) {
            const a = AUFLOESUNG[b.aufloesung];
            if (!a) fehler(`Auflösung: ${Object.keys(AUFLOESUNG).join(" oder ")}.`);
            [q.width, q.height] = a;
        }
        if (b.bitrate !== undefined) {
            q.bitrate = ganz(b.bitrate, 1000, 20000, "Bitrate (kbit/s)");
            q.maxrate = q.bitrate;
            q.bufsize = Math.round(q.bitrate * 1.5);
        }
        if (b.fps !== undefined) q.fps = ganz(b.fps, 10, 60, "Bilder pro Sekunde");
        roh.streamQuality = q;
    }
    if (b.filter !== undefined && b.filter !== "eigene") {
        if (!FILTER[b.filter]) fehler(`Bildfilter: ${Object.keys(FILTER).join(", ")}.`);
        roh.videoFilters = { ...FILTER[b.filter] };
    }
    const k = {};
    if (b.kameraIp !== undefined && String(b.kameraIp).trim() && String(b.kameraIp).trim() !== kameraHost(alt)) k.ip = ipv4(b.kameraIp);
    if (b.kameraPasswort !== undefined && String(b.kameraPasswort) !== "") {
        const p = String(b.kameraPasswort);
        if (p.length > 100 || /[\s"'\\]/.test(p)) fehler("Kamera-Passwort: höchstens 100 Zeichen, ohne Leerzeichen und Anführungszeichen.");
        k.passwort = p;
    }
    if (k.ip !== undefined || k.passwort !== undefined) kameraSetzen(roh, k);
    return roh;
}

/** config.json sicher schreiben: vorher eine Sicherung config.json.bak, dann über eine Zwischendatei. */
export function speichern(rootDir, roh) {
    const datei = path.join(rootDir, "config.json");
    try {
        fs.copyFileSync(datei, `${datei}.bak`);
    } catch {}
    fs.writeFileSync(`${datei}.tmp`, JSON.stringify(roh, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(`${datei}.tmp`, datei);
}

export function rohLesen(rootDir) {
    return JSON.parse(fs.readFileSync(path.join(rootDir, "config.json"), "utf8"));
}

/** Anfrage aus dem eigenen Netz (Vereinsnetz/Pi selbst)? Nur dann ist das erste Koppeln erlaubt. */
export function privateAdresse(ip) {
    const s = String(ip || "").replace(/^::ffff:/, "");
    if (s === "::1" || /^127\./.test(s) || /^10\./.test(s) || /^192\.168\./.test(s)) return true;
    const m = /^172\.(\d+)\./.exec(s);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    return /^f[cd][0-9a-f]{2}:/i.test(s) || /^fe80:/i.test(s);
}

/** Läuft die Software unter pm2 oder systemd? Dann startet sie nach einem Beenden von selbst neu. */
export function neustartMoeglich(env = process.env) {
    return env.pm_id !== undefined || !!env.INVOCATION_ID;
}
