import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { GoogleOAuthProvider } from '@react-oauth/google'
import './index.css'
import App from './App.jsx'

const googleClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim()

if (!googleClientId) {
  // Keep app running while making the missing setup explicit in console.
  console.error('Missing VITE_GOOGLE_CLIENT_ID. Google sign-in will be disabled.')
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <GoogleOAuthProvider clientId={googleClientId}>
      <App />
    </GoogleOAuthProvider>
  </StrictMode>,
)
