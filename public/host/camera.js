'use strict';

/* P4-2 lane C: QR camera scanning and pairing, moved out of public/app.js.
   Classic script loaded by index.html after host/players.js; top-level names
   are shared with every other page script, so do not redeclare names that live
   in app.js, public/scores.js or the other host/*.js files. app.js (render,
   page) and host/session.js call into this file at runtime, after every script
   has loaded. */

/* Camera state: the scoring scanner, the pairing scanner, the cards in view
   and the serialized camera task queue. */

let scanner, pairScanner;
/* When each QR code was last seen by the scoring camera. A card counts once until
   it has been out of view for CARD_GONE_MS, also across a question change. */
const CARD_GONE_MS = 1500;
const cardsInView = new Map();
let cameraTask = Promise.resolve();

/* ---------- Camera helpers ---------- */

function cameraAction(action) {
  const task = cameraTask.then(action);
  cameraTask = task.catch(error => console.warn('camera_operation_failed', error));
  return task;
}

function cameraError(error) {
  const reason = String(error?.name || '') + ' ' + String(error?.message || error);
  if (reason.includes('https_required')) return 'Open ScoreScan via HTTPS om de camera te gebruiken.';
  if (reason.includes('camera_unsupported'))
    return 'Deze browser ondersteunt geen cameratoegang. Open ScoreScan in Chrome of Safari.';
  if (reason.includes('scanner_unavailable'))
    return 'De QR-scanner kon niet laden. Vernieuw de pagina en probeer opnieuw.';
  if (reason.includes('connection_closed'))
    return 'Geen verbinding. Wacht tot de status weer Live is en voeg de speler opnieuw toe.';
  if (reason.includes('camera_video_failed'))
    return 'De camera geeft geen beeld. Sluit andere camera-apps en vernieuw deze pagina.';
  if (/NotAllowed|SecurityError|Permission denied/i.test(reason))
    return 'Cameratoegang is geblokkeerd. Sta de camera toe in de site-instellingen van je browser.';
  if (/NotReadable|TrackStart|Could not start video source|in use/i.test(reason))
    return 'De camera is bezet. Sluit andere camera-apps of browsertabbladen en probeer opnieuw.';
  if (/NotFound|DevicesNotFound/i.test(reason)) return 'Geen camera gevonden op dit apparaat.';
  return 'Camera kon niet starten. Controleer de cameratoegang en probeer opnieuw.';
}

function cameraPreflight() {
  if (!globalThis.isSecureContext) throw Error('https_required');
  if (!navigator.mediaDevices?.getUserMedia) throw Error('camera_unsupported');
  if (typeof Html5Qrcode !== 'function') throw Error('scanner_unavailable');
}

function cameraReady(instance, id) {
  if (instance.isScanning) return Promise.resolve();
  const video = $('#' + id + ' video');
  if (!video) throw Error('camera_video_failed');
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      video.removeEventListener('playing', playing);
      video.removeEventListener('error', failed);
      if (error) {
        for (const track of video.srcObject?.getTracks() || []) track.stop();
        reject(error);
      } else {
        resolve();
      }
    };
    const playing = () => finish(instance.isScanning ? null : Error('camera_video_failed'));
    const failed = () => finish(Error('camera_video_failed'));
    const timer = setTimeout(failed, 10000);
    video.addEventListener('playing', playing, { once: true });
    video.addEventListener('error', failed, { once: true });
  });
}

async function stopScanner(instance) {
  const current = instance.getState();
  if (current === Html5QrcodeScannerState.SCANNING || current === Html5QrcodeScannerState.PAUSED) await instance.stop();
  instance.clear();
}

async function stopCameras() {
  if (scanner) {
    await stopScanner(scanner);
    scanner = null;
    $('#reader').classList.remove('live');
    $('#stop').classList.add('hidden');
    $('#start').classList.remove('hidden');
    feedback('ready', 'Scanner gestopt', 'Start de camera wanneer de volgende winnaar klaarstaat.');
  }
  if (pairScanner) {
    await stopScanner(pairScanner);
    pairScanner = null;
    $('#pairStatus').textContent = 'Camera gestopt.';
  }
}

/* ---------- Camera wiring ---------- */

$('#start').onclick = async () => {
  if (!canScore()) {
    toast('Start eerst een spel om winnaars te scannen.');
    return;
  }
  $('#start').disabled = true;
  try {
    await cameraAction(async () => {
      await stopCameras();
      cameraPreflight();
      scanner = new Html5Qrcode('reader');
      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 15,
          aspectRatio: 1,
          qrbox: (width, height) => {
            const size = Math.min(240, Math.floor(Math.min(width, height) * 0.8));
            return { width: size, height: size };
          }
        },
        code => {
          const now = Date.now();
          const stillInView = now - (cardsInView.get(code) ?? -Infinity) < CARD_GONE_MS;
          cardsInView.set(code, now);
          if (stillInView) return;
          gameAction('scan.award', { code, idempotencyKey: crypto.randomUUID() });
        },
        () => {}
      );
      await cameraReady(scanner, 'reader');
      $('#reader').classList.add('live');
      $('#start').classList.add('hidden');
      $('#stop').classList.remove('hidden');
      feedback('ready', 'Scanner actief', 'Scan een persoonlijke QR-code.');
    });
  } catch (error) {
    feedback('error', 'Camera niet beschikbaar', cameraError(error));
  } finally {
    $('#start').disabled = false;
  }
};

$('#stop').onclick = () =>
  cameraAction(stopCameras).catch(error => feedback('error', 'Camera kon niet stoppen', cameraError(error)));

$('#pair').onclick = async () => {
  const name = $('#playerName').value.trim();
  const playerType = $('#playerType').value;
  if (!name) {
    $('#pairStatus').textContent = 'Vul eerst een naam in.';
    $('#playerName').focus();
    return;
  }
  $('#pair').disabled = true;
  $('#pairStatus').textContent = 'Camera starten...';
  try {
    await cameraAction(async () => {
      await stopCameras();
      cameraPreflight();
      pairScanner = new Html5Qrcode('pairReader');
      let paired = false;
      await pairScanner.start(
        { facingMode: 'environment' },
        { fps: 12, qrbox: 230 },
        code => {
          if (paired) return;
          paired = true;
          cameraAction(async () => {
            await stopCameras();
            if (ws?.readyState !== 1) throw Error('connection_closed');
            send({ type: 'player.add', name, playerType, code });
            $('#playerName').value = '';
            $('#pairStatus').textContent = 'QR-code gescand en verzonden.';
            toast('QR-code verzonden. Controleer de deelnemerslijst.');
          }).catch(error => {
            $('#pairStatus').textContent = cameraError(error);
          });
        },
        () => {}
      );
      await cameraReady(pairScanner, 'pairReader');
      $('#pairStatus').textContent = 'Camera actief. Houd de QR-code voor de camera.';
    });
  } catch (error) {
    const message = cameraError(error);
    $('#pairStatus').textContent = message;
    toast(message);
  } finally {
    $('#pair').disabled = false;
  }
};
