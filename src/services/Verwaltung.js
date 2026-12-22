// Verwaltung aus SnookerCloud: Version und Zustand melden, Update starten.
// Geschützt mit "verwaltungSchluessel" aus config.json (fehlt er, ist die Verwaltung aus).
// Erlaubt ist nur das Wechseln auf freigegebene Zweige über update.sh, keine beliebigen Befehle.
// Ein Update startet nie, solange ein Stream läuft.
import { execFile, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import config from "../config.js";
import logger from "../utils/logger.js";
import * as einrichtung from "./Einrichtung.js";

const ZWEIGE = Array.isArray(config.updateZweige) && config.updateZweige.length ? config.updateZweige : ["main", "vorschlaege"];
const LOG = path.join(config.rootDir, "logs", "update.log");
const EXIT = path.join(config.rootDir, "logs", "update.exit");

function git(args, timeout = 8000) {
    return new Promise((resolve) => {
        execFile("git", args, { cwd: config.rootDir, timeout }, (err, stdout) => resolve(err ? "" : String(stdout).trim()));
    });
}

function erlaubt(req) {
    const soll = String(config.verwaltungSchluessel || "");
    if (soll.length < 16) return { ok: false, status: 403, error: "Verwaltung ist auf diesem Pi nicht eingerichtet (verwaltungSchluessel in config.json)." };
    const ist = String(req.get("x-verwaltung") || "");
    const a = crypto.createHash("sha256").update(ist).digest();
    const b = crypto.createHash("sha256").update(soll).digest();
    if (!crypto.timingSafeEqual(a, b)) return { ok: false, status: 401, error: "Schlüssel falsch." };
    return { ok: true };
}

function lesen(datei, max = 4000) {
    try {
        const s = fs.readFileSync(datei, "utf8");
        return s.length > max ? s.slice(-max) : s;
    } catch {
        return "";
    }
}

function temperatur() {
    try {
        return Math.round(Number(fs.readFileSync("/sys/class/thermal/thermal_zone0/temp", "utf8")) / 100) / 10;
    } catch {
        return null;
    }
}

const MAX_UPDATE_MS = 30 * 60_000;

// Commits als kurze Liste fürs Changelog (ohne Merge-Commits, neueste zuerst)
async function commits(bereich, max = 30) {
    const out = await git(["log", "--no-merges", `-n${max}`, "--format=%h%x1f%s%x1f%cI", bereich]);
    return out
        ? out.split("\n").map((z) => {
              const [commit, text, datum] = z.split("\x1f");
              return { commit, text, datum };
          })
        : [];
}

// Stand des Updates aus dem Protokoll: gilt auch nach dem Neustart der Software mitten im Update
function updateStand() {
    const protokoll = lesen(LOG, 200_000);
    const exitCode = lesen(EXIT).trim();
    const start = /gestartet: (\S+)/.exec(protokoll);
    const gestartet = start ? Date.parse(start[1]) : NaN;
    const laeuft = !exitCode && Number.isFinite(gestartet) && Date.now() - gestartet < MAX_UPDATE_MS;
    const schritte = [...protokoll.matchAll(/^▶ Schritt (\d+)\/(\d+): (.*)$/gm)];
    const letzter = schritte[schritte.length - 1];
    const zeilen = protokoll.split("\n").map((z) => z.trim()).filter(Boolean);
    return {
        laeuft,
        exitCode,
        gestartet: Number.isFinite(gestartet) ? new Date(gestartet).toISOString() : null,
        ziel: /Update auf „([^“]+)“/.exec(protokoll)?.[1] || null,
        vorher: /^Bisheriger Stand: ([0-9a-f]{7,40})/m.exec(protokoll)?.[1] || null,
        schritt: letzter ? Number(letzter[1]) : 0,
        schritte: letzter ? Number(letzter[2]) : 5,
        schrittText: letzter ? letzter[3] : null,
        letzteZeile: zeilen[zeilen.length - 1] || null,
        protokoll: protokoll.slice(-3000),
    };
}

let paketVersion = "";
try {
    paketVersion = JSON.parse(fs.readFileSync(path.join(config.rootDir, "package.json"), "utf8")).version || "";
} catch {}

export default function verwaltung(app, istStreamAktiv) {
    const pruefen = (req, res) => {
        const e = erlaubt(req);
        if (!e.ok) {
            res.status(e.status).json({ error: e.error });
            return false;
        }
        return true;
    };

    app.get("/verwaltung/info", async (req, res) => {
        if (!pruefen(req, res)) return;
        const zweig = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
        // Auf Wunsch neue Version suchen (git fetch, dauert ein paar Sekunden)
        if (req.query.suchen && zweig) await git(["fetch", "--quiet", "--prune", "origin"], 30000);
        const [commit, text, datum, hinter] = await Promise.all([
            git(["rev-parse", "--short", "HEAD"]),
            git(["log", "-1", "--format=%s"]),
            git(["log", "-1", "--format=%cI"]),
            zweig ? git(["rev-list", "--count", `HEAD..origin/${zweig}`]) : Promise.resolve(""),
        ]);
        const u = updateStand();
        // Changelog: was auf jedem erlaubten Zweig neu ist gegenüber dem installierten Stand
        const neuerungen = {};
        for (const z of ZWEIGE) neuerungen[z] = await commits(`HEAD..origin/${z}`);
        // Nach einem erfolgreichen Update: was dabei hinzugekommen ist
        const eingespielt = u.exitCode === "0" && u.vorher ? await commits(`${u.vorher}..HEAD`) : [];
        res.json({
            software: "gsa-stream",
            version: paketVersion,
            // Diese Software lässt sich aus SnookerCloud einrichten (/verwaltung/einstellungen)
            einrichtung: true,
            zweig: zweig || null,
            commit: commit || null,
            commitText: text || null,
            commitDatum: datum || null,
            neuere: hinter === "" ? null : Number(hinter),
            zweige: ZWEIGE,
            streamLaeuft: !!istStreamAktiv(),
            temperatur: temperatur(),
            last: os.loadavg().map((x) => Math.round(x * 100) / 100),
            kerne: os.cpus().length,
            ramFreiMb: Math.round(os.freemem() / 1048576),
            ramGesamtMb: Math.round(os.totalmem() / 1048576),
            laufzeitSek: Math.round(process.uptime()),
            hostname: os.hostname(),
            neuerungen,
            update: {
                laeuft: u.laeuft,
                ergebnis: u.exitCode === "" ? null : u.exitCode === "0" ? "ok" : "fehler",
                gestartet: u.gestartet,
                ziel: u.ziel,
                schritt: u.schritt,
                schritte: u.schritte,
                schrittText: u.schrittText,
                letzteZeile: u.letzteZeile,
                eingespielt,
                protokoll: u.protokoll,
            },
        });
    });

    app.post("/verwaltung/update", async (req, res) => {
        if (!pruefen(req, res)) return;
        const ziel = String(req.body?.zweig || "");
        if (!ZWEIGE.includes(ziel)) return res.status(400).json({ error: `Nur diese Zweige sind erlaubt: ${ZWEIGE.join(", ")}` });
        if (istStreamAktiv()) return res.status(409).json({ error: "Gerade läuft ein Stream. Update erst danach." });
        if (updateStand().laeuft) return res.status(409).json({ error: "Ein Update läuft bereits." });
        try {
            fs.mkdirSync(path.dirname(LOG), { recursive: true });
            fs.rmSync(EXIT, { force: true });
            fs.writeFileSync(LOG, `Update auf „${ziel}“ gestartet: ${new Date().toISOString()}\n`);
        } catch {}
        logger.info(`VERWALTUNG: Update auf ${ziel}`);
        // Doppelt abgekoppelt (setsid + Hintergrund), damit der Neustart durch pm2/systemd das Skript nicht mit beendet
        const befehl = `cd "${config.rootDir}" && UPDATE_AUTOMATISCH=1 bash ./update.sh "$1" >> "${LOG}" 2>&1; echo $? > "${EXIT}"`;
        const kind = spawn("setsid", ["bash", "-c", `nohup bash -c '${befehl.replace(/'/g, `'\\''`)}' _ "${ziel}" >/dev/null 2>&1 &`], { detached: true, stdio: "ignore" });
        kind.on("error", (e) => {
            logger.error("VERWALTUNG: Update ließ sich nicht starten", e);
            try {
                fs.appendFileSync(LOG, `Update ließ sich nicht starten: ${e.message}\n`);
                fs.writeFileSync(EXIT, "1\n");
            } catch {}
        });
        kind.unref();
        res.json({ ok: true, message: `Update auf „${ziel}“ läuft. Die Software startet danach neu.` });
    });

    // Erstes Koppeln aus SnookerCloud: Solange auf dem Pi noch kein Schlüssel steht, darf SnookerCloud
    // aus dem Vereinsnetz einmal einen setzen. Danach gilt nur noch dieser (neuer Schlüssel nur mit dem alten).
    app.post("/verwaltung/koppeln", (req, res) => {
        const neu = String(req.body?.schluessel || "");
        if (neu.length < 24 || neu.length > 200 || !/^[A-Za-z0-9_-]+$/.test(neu)) return res.status(400).json({ error: "Ungültiger Schlüssel." });
        const vorhanden = String(config.verwaltungSchluessel || "").length >= 16;
        if (vorhanden) {
            // Schlüssel wechseln geht nur mit dem bisherigen
            if (!pruefen(req, res)) return;
        } else {
            if (config.koppelnAus === true) return res.status(403).json({ error: "Koppeln ist auf diesem Pi abgeschaltet (koppelnAus in config.json)." });
            const ip = req.socket?.remoteAddress || "";
            if (!einrichtung.privateAdresse(ip)) return res.status(403).json({ error: "Koppeln nur aus dem eigenen Netz." });
        }
        try {
            const roh = einrichtung.rohLesen(config.rootDir);
            roh.verwaltungSchluessel = neu;
            einrichtung.speichern(config.rootDir, roh);
        } catch (e) {
            logger.error("VERWALTUNG: Koppeln, config.json nicht geschrieben", e);
            return res.status(500).json({ error: "config.json ließ sich nicht schreiben." });
        }
        config.verwaltungSchluessel = neu;
        logger.info(`VERWALTUNG: mit SnookerCloud gekoppelt (${req.socket?.remoteAddress || "?"})`);
        res.json({ ok: true });
    });

    // Einstellungen (Overlay-Link, Tisch, Logos, Qualität, Kamera …) lesen und ändern
    app.get("/verwaltung/einstellungen", (req, res) => {
        if (!pruefen(req, res)) return;
        try {
            res.json({ einstellungen: einrichtung.lesen(einrichtung.rohLesen(config.rootDir)), streamLaeuft: !!istStreamAktiv(), neustartMoeglich: einrichtung.neustartMoeglich() });
        } catch (e) {
            res.status(500).json({ error: "config.json ließ sich nicht lesen." });
        }
    });

    app.put("/verwaltung/einstellungen", (req, res) => {
        if (!pruefen(req, res)) return;
        if (istStreamAktiv()) return res.status(409).json({ error: "Gerade läuft ein Stream. Einstellungen erst danach ändern." });
        if (updateStand().laeuft) return res.status(409).json({ error: "Gerade läuft ein Update." });
        let neu;
        try {
            const alt = einrichtung.rohLesen(config.rootDir);
            neu = einrichtung.anwenden(alt, req.body?.einstellungen);
            einrichtung.speichern(config.rootDir, neu);
        } catch (e) {
            if (e instanceof einrichtung.EinrichtungsFehler) return res.status(400).json({ error: e.message });
            logger.error("VERWALTUNG: Einstellungen nicht gespeichert", e);
            return res.status(500).json({ error: "config.json ließ sich nicht schreiben." });
        }
        const neustart = einrichtung.neustartMoeglich();
        logger.info(`VERWALTUNG: Einstellungen geändert${neustart ? ", Neustart" : ""}`);
        res.json({
            ok: true,
            einstellungen: einrichtung.lesen(neu),
            neustart,
            message: neustart ? "Gespeichert. Die Stream-Software startet neu (etwa 10 Sekunden)." : "Gespeichert. Bitte die Stream-Software neu starten (im Zweifel den Pi aus- und wieder einschalten).",
        });
        // pm2 bzw. systemd starten die Software gleich wieder, dann gilt die neue config.json
        if (neustart) setTimeout(() => process.exit(0), 800);
    });
}
