const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

// Simple health endpoint used by frontend dev proxy and checks
app.get("/api/ping", (req, res) => {
  res.json({ ok: true, env: "backend", timestamp: Date.now() });
});

// Keep a placeholder /api/detect for future server-side detection. Currently the app
// performs face detection in the browser (face-api.js). This endpoint returns 501 to
// make it explicit that server-side detection is not implemented.
app.post("/api/detect", (req, res) => {
  res.status(501).json({ error: "server-side detect not implemented; use client-side face-api" });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log("Backend listening on", PORT));
