import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

import adminGuardsRouter from './routes/adminGuards.js';
import biometricsRouter from './routes/biometrics.js';
import shiftsRouter from './routes/shifts.js';
import patrolsRouter from './routes/patrols.js';
import panicRouter from './routes/panic.js';
import messagesRouter from './routes/messages.js';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/admin/guards', adminGuardsRouter);
app.use('/biometrics', biometricsRouter);
app.use('/shifts', shiftsRouter);
app.use('/patrols', patrolsRouter);
app.use('/panic', panicRouter);
app.use('/messages', messagesRouter);

const port = process.env.PORT || 8080;
app.listen(port, () => {
  console.log(`Backend listening on ${port}`);
});