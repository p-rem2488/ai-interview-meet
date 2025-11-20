
Lightweight backend used for development

This simple Express server provides a health endpoint used by the front-end dev proxy.

Install and start (PowerShell):

        cd server
        npm install
        npm start

Endpoints:
- GET /api/ping  -> { ok: true }
- POST /api/detect -> 501 Not Implemented (face-detection is performed client-side using face-api.js)

Notes:
- The project originally contained an ONNX-based detection service. That has been removed
    in favor of client-side face-api detection. If you want server-side detection later we can
    reintroduce a dedicated service.
