
# Interview MVP — Final (Firebase config baked in)

This build already includes the Firebase configuration you provided (Auth + Firestore signaling enabled).
Follow these exact steps to run locally in Visual Studio Code.

## Requirements
- Node.js v16 or newer
- Google Chrome (recommended for Web Speech API)

## Steps
1. Open this project folder in Visual Studio Code.
2. Install dependencies:
   ```
   npm install
   ```
3. Start the dev server:
   ```
   npm run dev
   ```
4. Open the URL printed by Vite (usually http://localhost:5173).

## Firestore setup (if not already)
- In Firebase Console -> Firestore Database, ensure Firestore exists (create if needed).
- Authentication -> Sign-in method -> enable Email/Password.
- For testing, use test mode rules or ensure your signed-in users can read/write.

## Demo
- Open two browser windows (normal and incognito recommended).
- Register/login as interviewer in one, create a room.
- In the interviewer window click Create/Join (Auto) to send offer via Firestore.
- In the candidate window join same room and click Create/Join (Auto) — the app listens for offer and responds automatically.
- Click Start Monitoring to load TF models and the monitoring panel will update.

If you want additional UI polish (icons, animation) or to deploy this to a hosting provider (Vercel/Netlify), I can help next.
