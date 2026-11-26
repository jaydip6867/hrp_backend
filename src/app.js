const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const apiRoutes = require('./routes/api');

const app = express();

// Trust reverse proxy (Render, Vercel, Heroku load balancers)
app.set('trust proxy', 1);

// Allowed origins for CORS (Local development and live Vercel frontend)
const allowedOrigins = [
  'https://cweb-attandance.vercel.app',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000',
  'http://localhost:5050'
];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith('.vercel.app') ||
      origin.includes('localhost') ||
      origin.includes('127.0.0.1')
    ) {
      return callback(null, true);
    }
    return callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin']
}));

// Preflight CORS handler
app.options('*', cors());

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static uploads serving with directory guarantee
const uploadsDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', express.static(uploadsDir));

// Health check endpoints for Render, monitoring services
app.get('/health', (req, res) => res.status(200).json({ status: 'healthy', uptime: process.uptime() }));
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'Employee Management System API v1',
    uptime: process.uptime()
  });
});

// Serve frontend dist if available (unified mode)
const frontendDist = path.join(__dirname, '../../frontend/dist');
const hasFrontendDist = fs.existsSync(path.join(frontendDist, 'index.html'));

if (hasFrontendDist) {
  app.use(express.static(frontendDist));
}

// Mount Master API v1 router
app.use('/api/v1', apiRoutes);

// Root and catch-all handler
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
    return next();
  }
  if (hasFrontendDist) {
    return res.sendFile(path.join(frontendDist, 'index.html'));
  }
  res.json({
    status: 'online',
    service: 'Employee Management System API',
    frontend: 'https://cweb-attandance.vercel.app',
    apiBase: '/api/v1',
    healthCheck: '/api/health'
  });
});

// Centralized error handler
app.use((err, req, res, next) => {
  console.error('Unhandled Application Error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

module.exports = app;
