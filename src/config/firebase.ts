import { initializeApp } from 'firebase/app';
import { getAuth, setPersistence, browserLocalPersistence } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { getDatabase } from 'firebase/database';

// Firebase configuration using Environment Variables for better security/portability
export const firebaseConfig = {
  apiKey: "AIzaSyCG7QOtB7a7uZzzFo5kOMOKPoLIELTkOk4",
  authDomain: "hpservices-29a44.firebaseapp.com",
  databaseURL: "https://hpservices-29a44-default-rtdb.firebaseio.com",
  projectId: "hpservices-29a44",
  storageBucket: "hpservices-29a44.appspot.com",
  messagingSenderId: "542845890290",
  appId: "1:542845890290:web:18d83a41e196b1cc2a6a6b",
  measurementId: "G-B8PVV22FM1"
};

// فحص سريع لمتغيرات البيئة لحل مشكلة الشاشة البيضاء في Vercel
if (!firebaseConfig.apiKey) {
  console.warn("FIREBASE API KEY IS MISSING. Make sure to add VITE_FIREBASE_API_KEY in Vercel Environment Variables. Using default local values if possible.");
}

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firebase services
export const auth = getAuth(app);
// Enforce persistent local auth state across reloads, tab switches, and browser restarts
setPersistence(auth, browserLocalPersistence).catch(() => {
  // Silent fallback to standard memory/session if local storage is restricted
});
let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager()
    })
  });
} catch {
  dbInstance = getFirestore(app);
}
export const db = dbInstance;
export const storage = getStorage(app);
export const rtdb = getDatabase(app);

export default app;
