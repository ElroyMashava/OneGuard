// src/firebase.js
import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyDZPy9g3po91JgAR5dF7fy_v6dAU2w0g8Q",
  authDomain: "project-8-c07f5.firebaseapp.com",
  databaseURL: "https://project-8-c07f5-default-rtdb.firebaseio.com",
  projectId: "project-8-c07f5",
  storageBucket: "project-8-c07f5.firebasestorage.app",
  messagingSenderId: "1059331798569",
  appId: "1:1059331798569:web:abbcc963ee000573088e38",
  measurementId: "G-ZT9P26R2SQ"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export default app;


