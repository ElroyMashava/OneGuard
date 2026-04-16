import express from 'express';
import { authAdmin, dbAdmin } from '../firebaseAdmin.js';

const router = express.Router();

router.post('/', async (req, res) => {
  try {
    const { name, email, password, phone } = req.body;

    if (!name || !email || !password || !phone) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const userRecord = await authAdmin.createUser({
      email,
      password,
      displayName: name,
    });

    const uid = userRecord.uid;
    const now = new Date().toISOString();

    await dbAdmin.collection('users').doc(uid).set({
      role: 'guard',
      email,
      createdAt: now,
    });

    await dbAdmin.collection('guards').doc(uid).set({
      name,
      email,
      phone,
      status: 'off_duty',
      currentSiteId: null,
      currentSiteName: '',
      weeklyDeployments: 0,
      biometricEnabled: false,
      shiftActive: false,
      patrolActive: false,
      createdAt: now,
    });

    return res.json({ ok: true, uid });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
});

export default router;
