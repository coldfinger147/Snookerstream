import fetch from "node-fetch";
import config from "../config.js";
import logger from "../utils/logger.js";
import sleep from "../utils/sleep.js";

// Schärfe beim Stream-Start: Die Kamera zoomt kurz daneben und dann wieder GENAU auf ihre Zoomstufe zurück.
// Das löst den Autofokus aus, ohne den Zoom zu verstellen. (Früher: 800 ms raus, 800 ms rein. Das landete
// nicht sicher auf derselben Stufe und hat so auf Dauer den Zoom verschoben, auch für die Kamera-Box.)
// Optional: "cameraZoom" in config.json = feste Zoomstufe, die beim Start angefahren wird.
const AUSSCHLAG = 3;

class CameraManager {
    async getToken() {
        const url =
            `http://${config.cameraIp}` +
            `/cgi-bin/api.cgi?cmd=Login&token=null`;

        const payload = [
            {
                cmd: "Login",
                action: 0,
                param: {
                    User: {
                        userName: config.cameraUser,
                        password: config.cameraPassword
                    }
                }
            }
        ];

        try {
            const response = await fetch(url, {
                method: "POST",
                headers: {
                    "Content-Type":
                        "application/json"
                },
                body: JSON.stringify(payload)
            });

            const data =
                await response.json();

            const token =
                data?.[0]?.value?.Token?.name;

            if (!token) {
                throw new Error(
                    "No camera token received"
                );
            }

            return token;
        } catch (err) {
            logger.error(
                `Camera login failed: ${err.message}`
            );

            return null;
        }
    }

    /** Ein Befehl an die Kamera; liefert die ganze Antwort oder null bei Fehler. */
    async befehl(token, cmd, param, action = 0) {
        const url =
            `http://${config.cameraIp}` +
            `/cgi-bin/api.cgi?cmd=${cmd}&token=${token}`;

        try {
            const response = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify([{ cmd, action, param }])
            });

            const antwort = (await response.json())?.[0];

            if (antwort?.code !== 0) {
                logger.warn(`Camera ${cmd} rejected: ${JSON.stringify(antwort?.error || antwort)}`);
                return null;
            }

            return antwort;
        } catch (err) {
            logger.error(`Camera ${cmd} failed: ${err.message}`);
            return null;
        }
    }

    async zoomLesen(token) {
        const a = await this.befehl(token, "GetZoomFocus", { channel: 0 }, 1);
        const wert = a?.value?.ZoomFocus;

        if (!wert) {
            return null;
        }

        const bereich = a?.range?.ZoomFocus?.zoom?.pos || {};

        return {
            zoom: Number(wert.zoom?.pos ?? 0),
            fokus: Number(wert.focus?.pos ?? 0),
            min: Number(bereich.min ?? 0),
            max: Number(bereich.max ?? 0)
        };
    }

    async zoomSetzen(token, pos) {
        return this.befehl(token, "StartZoomFocus", {
            ZoomFocus: { channel: 0, op: "ZoomPos", pos }
        });
    }

    /** Wartet, bis die Kamera die Zoomstufe erreicht hat (höchstens `maxMs`). */
    async warten(token, ziel, maxMs = 10000) {
        const ende = Date.now() + maxMs;

        while (Date.now() < ende) {
            await sleep(500);
            const s = await this.zoomLesen(token);

            if (s && Math.abs(s.zoom - ziel) <= 1) {
                return s;
            }
        }

        return null;
    }

    async resetFocus() {
        const token =
            await this.getToken();

        if (!token) {
            return false;
        }

        const stand = await this.zoomLesen(token);

        if (!stand || stand.max <= stand.min) {
            logger.warn("Camera reports no zoom range, skipping focus reset");
            return false;
        }

        const fest = Number.isInteger(config.cameraZoom) ? config.cameraZoom : null;
        const ziel = Math.max(stand.min, Math.min(stand.max, fest ?? stand.zoom));
        const daneben = ziel + AUSSCHLAG <= stand.max ? ziel + AUSSCHLAG : ziel - AUSSCHLAG;

        logger.info(`Starting camera focus reset (zoom ${stand.zoom} -> ${ziel})`);

        // Hat die Kamera-Box den Fokus festgehalten (Autofokus aus), für das Scharfstellen kurz einschalten
        const af = await this.befehl(token, "GetAutoFocus", { channel: 0 });
        const afWarAus = af?.value?.AutoFocus?.disable === 1;

        if (afWarAus) {
            await this.befehl(token, "SetAutoFocus", { AutoFocus: { channel: 0, disable: 0 } });
        }

        await this.zoomSetzen(token, daneben);
        await this.warten(token, daneben);
        await this.zoomSetzen(token, ziel);
        await this.warten(token, ziel);

        // Autofokus arbeitet nach dem Zoom noch ein paar Sekunden
        await sleep(4000);

        if (afWarAus) {
            await this.befehl(token, "SetAutoFocus", { AutoFocus: { channel: 0, disable: 1 } });
        }

        logger.info(
            "Camera focus reset completed"
        );

        return true;
    }
}

export default CameraManager;
