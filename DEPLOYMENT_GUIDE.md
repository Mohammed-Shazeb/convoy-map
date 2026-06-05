# ConvoyMap Deployment Guide

## Backend Deployment (Render)

### Prerequisites
- GitHub account with your repo pushed
- MongoDB Atlas account (free tier)
- Upstash Redis account (free tier) OR local Redis
- Google OAuth credentials

### Step 1: Set Up MongoDB Atlas
1. Go to https://www.mongodb.com/cloud/atlas
2. Create free cluster
3. Get connection string: `mongodb+srv://username:password@cluster.mongodb.net/convoymap`
4. Add your IP to Network Access

### Step 2: Set Up Upstash Redis (Optional but Recommended)
1. Go to https://upstash.com/
2. Create free Redis database
3. Get connection string: `rediss://default:password@host:port`

### Step 3: Deploy to Render
1. Go to https://render.com/
2. Sign up with GitHub
3. Click "New +" → "Web Service"
4. Connect your GitHub repo
5. Configure:

```
Name: convoymap-backend
Runtime: Node
Build Command: npm install
Start Command: npm start
```

6. Add Environment Variables:
```
PORT=9080
MONGO_URI=mongodb+srv://user:pass@cluster.mongodb.net/convoymap
GOOGLE_CLIENT_ID=your_google_client_id.apps.googleusercontent.com
REDIS_URL=rediss://default:password@host:port
FRONTEND_URL=https://your-frontend-url.vercel.app
NODE_ENV=production
```

7. Deploy (takes ~2-3 minutes)
8. Note your backend URL: `https://convoymap-backend.onrender.com`

---

## Frontend Deployment (Vercel)

### Step 1: Deploy to Vercel
1. Go to https://vercel.com/
2. Sign up with GitHub
3. Click "Add New..." → "Project"
4. Import your GitHub repo
5. Configure:

```
Framework: Vite
Root Directory: frontend
Build Command: npm run build
Output Directory: dist
```

6. Add Environment Variables:
```
VITE_API_BASE_URL=https://convoymap-backend.onrender.com/api
VITE_SOCKET_URL=https://convoymap-backend.onrender.com
VITE_GOOGLE_CLIENT_ID=your_google_client_id.apps.googleusercontent.com
```

7. Deploy (takes ~1-2 minutes)
8. Note your frontend URL: `https://convoymap.vercel.app`

---

## Post-Deployment Configuration

### 1. Update Google OAuth Redirect URIs
1. Go to Google Cloud Console
2. OAuth 2.0 Client IDs
3. Add authorized redirect URI:
   - `https://convoymap.vercel.app`

### 2. Update Backend CORS
Update `backend/server.js` CORS configuration with your production URLs:

```javascript
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:5173',
  process.env.FRONTEND_URL || 'http://localhost:3000',
].filter(Boolean);
```

### 3. Test Deployment
- ✅ Visit frontend: https://convoymap.vercel.app
- ✅ Sign in with Google
- ✅ Create a trip
- ✅ Check location updates working
- ✅ Check real-time updates via socket.io

---

## Troubleshooting

### Socket.io Connection Issues
**Problem:** Real-time updates not working
**Solution:**
```javascript
// frontend/.env
VITE_SOCKET_URL=https://convoymap-backend.onrender.com
```
Make sure backend and frontend URLs match exactly.

### CORS Errors
**Problem:** "Not allowed by CORS"
**Solution:** Check `FRONTEND_URL` in backend matches your Vercel domain

### MongoDB Connection Timeout
**Problem:** Can't connect to MongoDB
**Solution:**
1. Check IP whitelist in MongoDB Atlas
2. Use full connection string with `?retryWrites=true&w=majority`
3. Check `MONGO_URI` format is correct

### Redis Connection Issues
**Problem:** "Redis connection failed"
**Solution:**
- This is optional - app works without Redis (just slower)
- If you want it, use Upstash (managed Redis)
- Ensure `REDIS_URL` has correct format: `rediss://...`

---

## Cost Breakdown

| Service | Cost | Free Tier |
|---------|------|-----------|
| Render Backend | $7-12/month | ✅ Yes (limited) |
| Vercel Frontend | Free | ✅ Yes |
| MongoDB Atlas | Free | ✅ Yes (512MB) |
| Upstash Redis | ~$1-5/month | ✅ Yes (free tier) |
| Google OAuth | Free | ✅ Yes |
| **TOTAL** | **~$10-20/month** | **Can start free** |

---

## Alternative Deployment Options

### Option 2: Railway (Backend + Frontend)
- Both backend and frontend on Railway
- Simpler setup, single platform
- Cost: ~$5-10/month with free tier

### Option 3: Heroku (Legacy, not recommended)
- Heroku free tier ended
- Cost: $7+/month minimum
- Not recommended anymore

### Option 4: AWS (Full Control)
- EC2 for backend
- S3 + CloudFront for frontend
- RDS for database
- ElastiCache for Redis
- Cost: $5-50+/month depending on usage
- More complex setup

---

## Monitoring & Logs

### View Backend Logs (Render)
1. Go to Render dashboard
2. Select "convoymap-backend"
3. Click "Logs" tab
4. See real-time logs

### View Frontend Logs (Vercel)
1. Go to Vercel dashboard
2. Select your project
3. Click "Deployments"
4. See build logs and analytics

---

## Scaling Considerations

### When You Need to Upgrade:
1. **More Users** → Render Pro ($12/month)
2. **High Database Traffic** → MongoDB M10 cluster ($57/month)
3. **High Redis Usage** → Upstash Pro ($20/month)
4. **More Bandwidth** → Cloudflare (free/paid)

---

## Security Checklist Before Deploying

- [x] Change default environment variables
- [x] Use strong MongoDB password
- [x] Enable IP whitelist in MongoDB
- [x] Use HTTPS only (automatic with Render/Vercel)
- [x] Rotate Google OAuth credentials regularly
- [x] Monitor logs for errors
- [x] Set up error tracking (optional: Sentry)
- [x] Regular backups of MongoDB data

---

**You're ready to deploy! 🚀**
