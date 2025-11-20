// src/components/InterviewRoom.jsx
import React, { useEffect, useRef, useState } from "react";
import VideoCard from "./VideoCard";
import MonitoringPanel from "./MonitoringPanel";
import { sendSignal, onSignals, createRoom } from "../utils/signaling";
import { wordErrorRate } from "../utils/score";
import { firebaseConfig } from "../firebase";

// Helper: try CDN then local fallback for face-api.js
async function ensureFaceApiLoaded({
  localUrl = "/libs/face-api.min.js",
  cdnUrl = "https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/dist/face-api.min.js",
  timeout = 10000
} = {}) {
  if (window.faceapi) return;

  const loadScript = (src) =>
    new Promise((resolve, reject) => {
      const existing = Array.from(document.scripts).find((s) => s.src && s.src.includes(src.split("/").pop()));
      if (existing) {
        if (window.faceapi) return resolve();
        existing.addEventListener("load", () => (window.faceapi ? resolve() : reject(new Error("face-api loaded but missing global"))));
        existing.addEventListener("error", () => reject(new Error("Existing face-api script failed to load")));
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => (window.faceapi ? resolve() : reject(new Error("face-api loaded but missing global")));
      s.onerror = () => reject(new Error("Failed to load script: " + src));
      document.head.appendChild(s);
    });

  // Prefer the local wrapper/script when available (developer placed it in public/libs)
  try {
    await Promise.race([
      loadScript(localUrl),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Local load timeout")), timeout))
    ]);
    return;
  } catch (localErr) {
    console.warn("ensureFaceApiLoaded: local load failed:", localErr.message || localErr);
  }

  // Fallback to CDN
  try {
    await Promise.race([
      loadScript(cdnUrl),
      new Promise((_, rej) => setTimeout(() => rej(new Error("CDN load timeout")), timeout))
    ]);
    return;
  } catch (cdnErr) {
    console.warn("ensureFaceApiLoaded: CDN load failed:", cdnErr.message || cdnErr);
  }

  throw new Error("Failed to load face-api from local wrapper and CDN");
}

/*
  InterviewRoom.jsx
  - dynamic loads face-api.js if missing
  - loads models (SSD Mobilenet + FaceLandmark 68)
  - uses coco-ssd (if available) for phone detection
  - computes EAR (eye-aspect ratio) from 68-landmark face-api landmarks
  - integrates WebRTC signaling via sendSignal/onSignals/createRoom
*/

// (face-api loader implemented earlier) Keep single ensureFaceApiLoaded above.

/////////////////////
// Component
/////////////////////
export default function InterviewRoom({ roomId = "DEMO", role = "candidate", onLeave }) {
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const canvasRef = useRef(null);

  const [status, setStatus] = useState({
    facePresent: false,
    multipleFaces: false,
    eyesClosed: false,
    phoneDetected: false,
    phoneDetected: false,
    transcript: "",
    score: 0,
    transcript: "",
    score: 0,
    tabSwitchCount: 0
  });

  const [isConnected, setIsConnected] = useState(false);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [detectionMode, setDetectionMode] = useState('fast'); // 'fast' (tiny) or 'accuracy' (ssd)

  const faceModelLoadedRef = useRef(false);
  const cocoModelRef = useRef(null);
  const faceModelRef = useRef(null); // wrapper that exposes estimateFaces
  const recogRef = useRef(null);
  const expectedText = useRef("");

  const eyesClosedCounterRef = useRef(0);
  const monitorLoop = useRef(null);
  const signalUnsubRef = useRef(null);
  const earHistoryRef = useRef([]); // store last N EAR values for smoothing
  const EAR_HISTORY_SIZE = 7;

  // ---------- Local media ----------
  useEffect(() => {
    startLocalStream();
    // global error handlers to capture unhandled rejections and errors from tf/wasm
    const onUnhandledRejection = (e) => {
      console.error('Unhandled promise rejection', e.reason || e);
    };
    const onError = (e) => {
      console.error('Global error', e.message || e);
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('error', onError);
    return () => {
      stopAll();
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('error', onError);
      if (signalUnsubRef.current) {
        try {
          signalUnsubRef.current();
        } catch (e) { }
        signalUnsubRef.current = null;
      }
    };
    // eslint-disable-next-line
    // eslint-disable-next-line
  }, []);

  // ---------- Tab Switch / Focus Loss Detection (Candidate Only) ----------
  useEffect(() => {
    if (role !== 'candidate') return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        setStatus(prev => ({ ...prev, tabSwitchCount: prev.tabSwitchCount + 1 }));
      }
    };

    const handleBlur = () => {
      setStatus(prev => ({ ...prev, tabSwitchCount: prev.tabSwitchCount + 1 }));
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleBlur);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleBlur);
    };
  }, [role]);

  async function startLocalStream() {
    try {
      console.log("Requesting camera & microphone...");
      const s = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: "user"
        },
        audio: true
      });
      localStreamRef.current = s;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = s;
        console.log("Local camera stream attached");
      }
    } catch (e) {
      console.error("startLocalStream error:", e);
      alert("Camera / mic access is required. " + (e && e.message ? e.message : ""));
    }
  }

  function stopAll() {
    try {
      localStreamRef.current?.getTracks?.().forEach((t) => t.stop());
      pcRef.current?.close?.();
      stopMonitoring();
    } catch (e) { }
  }

  // ---------- WebRTC signaling helpers ----------
  async function createOffer() {
    pcRef.current = new RTCPeerConnection();
    localStreamRef.current.getTracks().forEach((t) => pcRef.current.addTrack(t, localStreamRef.current));
    const remoteStream = new MediaStream();
    pcRef.current.ontrack = (e) => {
      e.streams[0].getTracks().forEach((t) => remoteStream.addTrack(t));
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
    };
    pcRef.current.onconnectionstatechange = () => {
      setIsConnected(pcRef.current.connectionState === "connected" || pcRef.current.connectionState === "completed");
    };
    pcRef.current.onicecandidate = async (e) => {
      if (e.candidate && firebaseConfig.apiKey !== "REPLACE_ME") {
        await sendSignal(roomId, { type: "ice", candidate: e.candidate });
      }
    };
    const offer = await pcRef.current.createOffer();
    await pcRef.current.setLocalDescription(offer);

    if (firebaseConfig.apiKey === "REPLACE_ME") {
      prompt("Share this offer with remote peer (copy entire JSON):", JSON.stringify(pcRef.current.localDescription));
    } else {
      await createRoom(roomId, { owner: role });
      await sendSignal(roomId, pcRef.current.localDescription);
    }
  }

  async function handleIncomingSignal(payload) {
    if (!pcRef.current) {
      pcRef.current = new RTCPeerConnection();
      localStreamRef.current.getTracks().forEach((t) => pcRef.current.addTrack(t, localStreamRef.current));
      const remoteStream = new MediaStream();
      pcRef.current.ontrack = (e) => {
        e.streams[0].getTracks().forEach((t) => remoteStream.addTrack(t));
        if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
      };
      pcRef.current.onconnectionstatechange = () => {
        setIsConnected(pcRef.current.connectionState === "connected" || pcRef.current.connectionState === "completed");
      };
      pcRef.current.onicecandidate = async (e) => {
        if (e.candidate && firebaseConfig.apiKey !== "REPLACE_ME") {
          await sendSignal(roomId, { type: "ice", candidate: e.candidate });
        }
      };
    }

    if (payload.type === "offer" || payload.type === "answer") {
      const desc = payload;
      await pcRef.current.setRemoteDescription(desc);
      if (desc.type === "offer") {
        const answer = await pcRef.current.createAnswer();
        await pcRef.current.setLocalDescription(answer);
        if (firebaseConfig.apiKey === "REPLACE_ME") {
          prompt("Send this answer back to remote peer (copy):", JSON.stringify(pcRef.current.localDescription));
        } else {
          await sendSignal(roomId, pcRef.current.localDescription);
        }
      }
    } else if (payload.type === "ice" && payload.candidate) {
      try {
        await pcRef.current.addIceCandidate(payload.candidate);
      } catch (e) {
        console.warn(e);
      }
    }
  }

  async function startSignalListener() {
    if (firebaseConfig.apiKey === "REPLACE_ME") return;
    if (signalUnsubRef.current) return;
    try {
      signalUnsubRef.current = onSignals(roomId, (payload) => {
        console.log("[signals] received", payload);
        if (!payload) return;
        handleIncomingSignal(payload).catch((e) => console.error("handleIncomingSignal error", e));
      });
      console.log("[signals] listening for room", roomId);
    } catch (e) {
      console.error("startSignalListener error", e);
    }
  }

  // ---------- Models loading ----------
  async function loadModels() {
    try {
      // Ensure face-api script available
      if (!window.faceapi) {
        throw new Error("face-api not available in window; ensure ensureFaceApiLoaded() ran");
      }
      // Try to load models from several candidate base paths. Prefer local /weights
      const BASES = [
        "/libs/weights", // try weights next to the local wrapper first
        "/weights", // local folder under public/weights
        "https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/weights",
        "https://unpkg.com/face-api.js@0.22.2/weights"
      ];
      let loaded = false;
      let lastErr = null;
      const manifestName = detectionMode === 'accuracy'
        ? 'ssd_mobilenetv1_model-weights_manifest.json'
        : 'tiny_face_detector_model-weights_manifest.json';
      const landmarkManifest = 'face_landmark_68_model-weights_manifest.json';

      for (const base of BASES) {
        try {
          console.log("Trying face-api weights base:", base);
          console.log("Trying face-api weights base:", base);
          // preflight fetch manifest to avoid loading HTML pages (index.html) or CORS errors
          // preflight fetch manifest to avoid loading HTML pages (index.html) or CORS errors
          const mUrl = `${base}/${manifestName}`;
          const lmUrl = `${base}/${landmarkManifest}`;
          let ok = false;
          try {
            const r = await fetch(mUrl, { method: 'GET' });
            if (r.ok) {
              const ct = r.headers.get('content-type') || '';
              const txt = await r.clone().text();
              if (ct.includes('application/json') || txt.trim().startsWith('[') || txt.trim().startsWith('{')) {
                // also check landmark manifest
                const r2 = await fetch(lmUrl, { method: 'GET' });
                if (r2.ok) {
                  ok = true;
                }
              }
            }
          } catch (pf) {
            console.warn('preflight manifest fetch failed for', base, pf);
          }
          if (!ok) {
            console.warn('manifest preflight failed for base, skipping:', base);
            lastErr = new Error('manifest preflight failed for ' + base);
            continue;
          }

          // Load nets depending on selected detectionMode
          if (detectionMode === 'accuracy') {
            // higher accuracy model
            await Promise.all([
              window.faceapi.nets.ssdMobilenetv1.loadFromUri(base),
              window.faceapi.nets.faceLandmark68Net.loadFromUri(base)
            ]);
          } else {
            // fast mode: tiny detector
            await Promise.all([
              window.faceapi.nets.tinyFaceDetector.loadFromUri(base),
              window.faceapi.nets.faceLandmark68Net.loadFromUri(base)
            ]);
          }
          loaded = true;
          console.log("Face-api models loaded from", base);
          addLog(`Models loaded from ${base}`);
          break;
        } catch (e) {
          console.warn("Failed to load face-api models from", base, e && e.message ? e.message : e);
          console.warn("Failed to load face-api models from", base, e && e.message ? e.message : e);
          lastErr = e;
        }
      }
      if (!loaded) {
        // Provide actionable guidance if all attempts failed
        const msg = `Failed to load face-api models from known locations. Last error: ${lastErr && lastErr.message ? lastErr.message : lastErr}.\n\n` +
          `Please download the model files into the project's public/weights directory. Example (PowerShell):\n` +
          `  mkdir -Force public\\weights; cd public\\weights;\n` +
          `  curl -LO https://raw.githubusercontent.com/justadudewhohacks/face-api.js/master/weights/ssd_mobilenetv1_model-weights_manifest.json;\n` +
          `  curl -LO https://raw.githubusercontent.com/justadudewhohacks/face-api.js/master/weights/face_landmark_68_model-weights_manifest.json;\n` +
          `  # then download referenced .bin shard files listed in the manifests (or fetch entire weights directory from the repo)\n` +
          `After placing weights in public/weights restart the dev server.`;
        console.error("loadModels error", msg);
        throw new Error(msg);
      }
      faceModelLoadedRef.current = true;

      // Create a wrapper that exposes estimateFaces API similar to face-landmarks-detection
      faceModelRef.current = {
        estimateFaces: async (opts) => {
          const v = opts && opts.input ? opts.input : opts;
          if (detectionMode === 'accuracy') {
            const options = new window.faceapi.SsdMobilenetv1Options({ minConfidence: 0.45 });
            return await window.faceapi.detectAllFaces(v, options).withFaceLandmarks(true);
          } else {
            const options = new window.faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.35 });
            return await window.faceapi.detectAllFaces(v, options).withFaceLandmarks(true);
          }
        }
      };

      // Load coco-ssd: prefer global window.cocoSsd, fallback to dynamic import
      try {
        if (window.cocoSsd && typeof window.cocoSsd.load === 'function') {
          cocoModelRef.current = await window.cocoSsd.load();
        } else {
          // dynamic import from node_modules (bundled by Vite)
          const coco = await import('@tensorflow-models/coco-ssd');
          cocoModelRef.current = await coco.load();
        }
        console.log("coco-ssd loaded.");
        console.log("coco-ssd loaded.");
      } catch (e) {
        console.warn("coco-ssd load failed", e);
        console.warn("coco-ssd load failed", e);
      }
    } catch (err) {
      console.error("loadModels error", err);
      throw err;
    }
  }

  // ---------- Frame analysis ----------
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  async function analyzeFrame() {
    const vid = localVideoRef.current;
    if (!vid || vid.readyState < 2) return;
    const newStatus = {
      facePresent: false,
      multipleFaces: false,
      eyesClosed: false,
      phoneDetected: false,
      tabSwitchCount: status.tabSwitchCount || 0
    };

    // Canvas setup
    const canvas = canvasRef.current;
    const ctx = canvas ? canvas.getContext('2d') : null;

    // Dimensions
    const displaySize = { width: vid.clientWidth, height: vid.clientHeight };
    const videoSize = { width: vid.videoWidth, height: vid.videoHeight };
    const scaleX = displaySize.width / videoSize.width;
    const scaleY = displaySize.height / videoSize.height;

    if (canvas && vid) {
      // Match canvas to display size
      if (canvas.width !== displaySize.width || canvas.height !== displaySize.height) {
        canvas.width = displaySize.width;
        canvas.height = displaySize.height;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    // phone/object detection (coco)
    try {
      if (cocoModelRef.current) {
        const objs = await cocoModelRef.current.detect(vid);
        // debug: occasionally log detections when nothing matched previously
        const PHONE_SCORE_THRESHOLD = 0.35; // lower threshold to be more permissive
        const matches = objs.filter((o) => {
          const name = (o.class || "").toLowerCase();
          return (name.includes("phone") || name.includes("cell") || name.includes("mobile")) && (o.score || 0) > PHONE_SCORE_THRESHOLD;
        });
        newStatus.phoneDetected = matches.length > 0;

        // Draw phone detections
        if (ctx && matches.length > 0) {
          matches.forEach(match => {
            // Scale bbox to display size
            let [x, y, width, height] = match.bbox;
            x *= scaleX;
            y *= scaleY;
            width *= scaleX;
            height *= scaleY;

            ctx.strokeStyle = 'red';
            ctx.lineWidth = 4;
            ctx.strokeRect(x, y, width, height);
            ctx.fillStyle = 'red';
            ctx.fillText(`Phone ${(match.score * 100).toFixed(0)}%`, x, y > 10 ? y - 5 : 10);
          });
        }

        if (!newStatus.phoneDetected && objs && objs.length > 0) {
          // helpful debug output to understand why phones are missed
          const top = objs.slice(0, 5).map((o) => ({ class: o.class, score: o.score }));
          console.debug('coco-ssd detections (no phone match):', top);
        }
      }
    } catch (e) {
      console.warn("obj detect error", e);
      console.warn("obj detect error", e);
    }

    // face detection + EAR calculation using 68-landmarks
    try {
      if (faceModelRef.current) {
        const faces = await faceModelRef.current.estimateFaces({ input: vid });
        newStatus.facePresent = !!(faces && faces.length > 0);
        newStatus.multipleFaces = !!(faces && faces.length > 1);

        // Draw faces
        if (ctx && faces && faces.length > 0) {
          // Resize results to match display size
          const resizedDetections = window.faceapi.resizeResults(faces, displaySize);
          resizedDetections.forEach((face, i) => {
            const box = face.detection ? face.detection.box : null;
            if (box) {
              ctx.strokeStyle = newStatus.multipleFaces ? 'red' : 'lime';
              ctx.lineWidth = 3;
              ctx.strokeRect(box.x, box.y, box.width, box.height);
            }
          });
        }

        if (faces && faces.length > 0) {
          // pick the largest face (heuristic) to focus analysis on primary subject
          let f = faces[0];
          if (faces.length > 1) {
            let maxArea = 0;
            for (const cand of faces) {
              const box = cand.detection && cand.detection.box;
              if (box) {
                const area = (box.width || 0) * (box.height || 0);
                if (area > maxArea) {
                  maxArea = area;
                  f = cand;
                }
              }
            }
          }
          // faceapi result: f.landmarks.positions is an array of {x,y}
          const landmarks = f?.landmarks?.positions;
          if (landmarks && landmarks.length >= 68) {
            // indices for 68-landmarks: left eye 36..41, right eye 42..47
            const LEFT = [36, 37, 38, 39, 40, 41];
            const RIGHT = [42, 43, 44, 45, 46, 47];

            const getPts = (idxs) => idxs.map((i) => landmarks[i]);

            const leftPts = getPts(LEFT);
            const rightPts = getPts(RIGHT);

            const computeEAR = (pts) => {
              if (!pts || pts.length < 6) return 0;
              const A = dist(pts[1], pts[5]); // p2 - p6
              const B = dist(pts[2], pts[4]); // p3 - p5
              const C = dist(pts[0], pts[3]); // p1 - p4
              return C === 0 ? 0 : (A + B) / (2.0 * C);
            };

            const leftEAR = computeEAR(leftPts);
            const rightEAR = computeEAR(rightPts);
            const count = (leftEAR > 0 ? 1 : 0) + (rightEAR > 0 ? 1 : 0) || 1;
            const ear = ((leftEAR > 0 ? leftEAR : 0) + (rightEAR > 0 ? rightEAR : 0)) / count;

            // smoothing: keep small history and use median to reduce jitter
            const h = earHistoryRef.current || [];
            h.push(Number.isFinite(ear) ? ear : 0);
            while (h.length > EAR_HISTORY_SIZE) h.shift();
            earHistoryRef.current = h;
            const sorted = [...h].sort((a, b) => a - b);
            const mid = Math.floor(sorted.length / 2);
            const smoothedEar = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

            const EYE_CLOSED_THRESHOLD = detectionMode === 'accuracy' ? 0.22 : 0.20; // slightly tuned
            const closed = smoothedEar > 0 ? smoothedEar < EYE_CLOSED_THRESHOLD : false;

            if (closed) {
              eyesClosedCounterRef.current = Math.min(eyesClosedCounterRef.current + 1, 6);
            } else {
              eyesClosedCounterRef.current = Math.max(eyesClosedCounterRef.current - 1, 0);
            }
            newStatus.eyesClosed = eyesClosedCounterRef.current >= 3;

            // debug
            // console.log('EAR', ear.toFixed(3), 'closed?', newStatus.eyesClosed);
          } else {
            eyesClosedCounterRef.current = 0;
            newStatus.eyesClosed = false;
          }
        } else {
          eyesClosedCounterRef.current = 0;
          newStatus.eyesClosed = false;
        }
      }
    } catch (e) {
      console.warn("face detect error", e);
      console.warn("face detect error", e);
    }

    setStatus((prev) => ({ ...prev, ...newStatus }));

    setStatus((prev) => ({ ...prev, ...newStatus }));
  }

  // ---------- monitoring lifecycle ----------
  async function startMonitoring() {
    if (role !== 'candidate') {
      alert("Monitoring is only for candidates.");
      return;
    }
    if (isMonitoring) return;
    setIsMonitoring(true);

    try {
      if (!window.tf) throw new Error("TensorFlow (tf) not available");

      // 1) ensure face-api script is present (dynamic loader)
      try {
        await ensureFaceApiLoaded();
        console.log("ensureFaceApiLoaded: faceapi present?", !!window.faceapi);
        console.log("ensureFaceApiLoaded: faceapi present?", !!window.faceapi);
      } catch (err) {
        console.warn("ensureFaceApiLoaded failed", err);
        console.warn("ensureFaceApiLoaded failed", err);
        // still attempt loadModels to surface clearer error (loadModels will throw)
      }

      // 2) load models
      await loadModels();

      // 3) ensure video ready
      const v = localVideoRef.current;
      if (v) {
        if (!(v.readyState >= 2 && v.videoWidth > 0)) {
          await new Promise((res, rej) => {
            const onPlay = () => {
              cleanup();
              res();
            };
            const onLoaded = () => {
              cleanup();
              res();
            };
            const onErr = (e) => {
              cleanup();
              rej(e);
            };
            function cleanup() {
              v.removeEventListener("play", onPlay);
              v.removeEventListener("loadedmetadata", onLoaded);
              v.removeEventListener("error", onErr);
            }
            v.addEventListener("play", onPlay);
            v.addEventListener("loadedmetadata", onLoaded);
            v.addEventListener("error", onErr);
            setTimeout(() => {
              cleanup();
              res();
            }, 3000);
          });
        }
        console.log("Video ready:", v.videoWidth, "x", v.videoHeight);
      }

      // 4) start speech recognition
      startSpeechRecognition();

      // 5) initial analyze then loop
      try {
        await analyzeFrame();
      } catch (e) {
        console.warn("initial analyzeFrame failed", e);
      }

      if (monitorLoop.current) clearInterval(monitorLoop.current);
      monitorLoop.current = setInterval(async () => {
        try {
          await analyzeFrame();
        } catch (err) {
          console.error("monitor loop error", err);
        }
      }, 700);

      console.log("startMonitoring: monitoring loop started");
    } catch (err) {
      console.error("startMonitoring error", err);
      setIsMonitoring(false);
      alert("Failed to start monitoring: " + (err.message || err));
    }
  }

  function stopMonitoring() {
    setIsMonitoring(false);
    if (monitorLoop.current) clearInterval(monitorLoop.current);
    stopSpeechRecognition();
  }

  // ---------- speech recognition ----------
  function startSpeechRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      console.warn("SpeechRecognition not available in this browser");
      setStatus((s) => ({ ...s, transcript: "SpeechRecognition not supported in this browser." }));
      return;
    }
    const recog = new SpeechRecognition();
    recog.continuous = true;
    recog.interimResults = true;
    recog.lang = "en-US";
    let recogRetries = 0;
    const MAX_RETRIES = 3;
    recog.onresult = (e) => {
      const transcript = Array.from(e.results).map((r) => r[0].transcript).join(" ");
      let score = 0;
      if (expectedText.current && expectedText.current.trim().length > 0) {
        const wer = wordErrorRate(expectedText.current, transcript);
        score = Math.max(0, 100 - Math.round(wer * 100));
      } else {
        const words = transcript.trim().split(/\s+/).filter(Boolean).length;
        score = Math.min(100, words * 5);
      }
      setStatus((s) => ({ ...s, transcript, score }));
    };
    recog.onerror = (e) => {
      console.warn("recog.onerror", e);
      // handle transient no-speech errors by restarting a few times
      if (e && e.error === 'no-speech' && recogRetries < MAX_RETRIES) {
        recogRetries += 1;
        try {
          recog.stop();
        } catch (ex) { }
        setTimeout(() => {
          try {
            recog.start();
          } catch (ex) { }
        }, 500);
      }
    };
    recog.onend = () => {
      // if monitoring is still active, try to restart recognition (sometimes stops silently)
      if (isMonitoring) {
        try {
          recog.start();
        } catch (e) { }
      }
    };
    try {
      recog.start();
      recogRef.current = recog;
      console.log("SpeechRecognition started");
    } catch (e) {
      console.warn("SpeechRecognition start error", e);
    }
  }

  function stopSpeechRecognition() {
    try {
      recogRef.current?.stop();
      recogRef.current = null;
    } catch (e) { }
  }

  // ---------- UI handlers ----------
  async function handleCreateOrJoin() {
    if (firebaseConfig.apiKey !== "REPLACE_ME") {
      await startSignalListener();
    }
    if (role === "interviewer") {
      await createOffer();
    } else {
      if (firebaseConfig.apiKey === "REPLACE_ME") {
        const s = prompt("Paste remote offer JSON here:");
        if (!s) return;
        const desc = JSON.parse(s);
        await handleIncomingSignal(desc);
      } else {
        await startSignalListener();
      }
    }
  }

  return (
    <div className="grid md:grid-cols-3 gap-4">
      <div className="md:col-span-2 space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-lg font-semibold">Room: {roomId || "DEMO"}</div>
          <div className="space-x-2">
            <button
              onClick={() => {
                stopAll();
                onLeave();
              }}
              className="px-3 py-1 bg-red-600 text-white rounded-lg"
            >
              End Meeting
            </button>
            <button
              onClick={() => {
                stopAll();
                onLeave();
              }}
              className="px-3 py-1 bg-slate-200 rounded-lg"
            >
              Logout
            </button>
          </div>
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          <VideoCard
            title="You (Local)"
            streamRef={localVideoRef}
            muted={true}
            onStartMonitoring={startMonitoring}
            onStopMonitoring={stopMonitoring}
            isMonitoring={isMonitoring}
            showControls={role === 'candidate'}
            canvasRef={canvasRef}
          />
          <VideoCard title="Remote" streamRef={remoteVideoRef} muted={false} />
        </div>

        <div className="bg-white rounded-2xl p-4 shadow flex gap-2">
          <button onClick={handleCreateOrJoin} className="px-3 py-2 bg-indigo-600 text-white rounded-lg">
            Create/Join (Auto)
          </button>
          {firebaseConfig.apiKey === "REPLACE_ME" && (
            <>
              <button
                onClick={() => {
                  const s = prompt("Paste remote offer JSON here:");
                  if (s) handleIncomingSignal(JSON.parse(s));
                }}
                className="px-3 py-2 bg-emerald-600 text-white rounded-lg"
              >
                Paste Offer
              </button>
              <div className="text-sm text-slate-500 self-center">Manual copy/paste signaling if Firebase not configured.</div>
            </>
          )}
        </div>
      </div>


      <div>
        <MonitoringPanel status={status} />
        {role === 'candidate' && (
          <div className="mt-4 bg-white p-4 rounded-2xl shadow space-y-2">
            <div className="text-xs text-slate-500 mt-2">
              Controls are now on the video feed. Hover over your video to Start/Stop monitoring.
            </div>
            <div className="text-xs text-slate-500">Note: Models are loaded in-browser. First load may take a few seconds.</div>
          </div>
        )}
      </div>
    </div>
  );
}
