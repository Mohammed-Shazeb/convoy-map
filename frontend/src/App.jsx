import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import HomePage from './pages/HomePage.jsx';
import CreateTripPage from './pages/CreateTripPage.jsx';
import JoinTripPage from './pages/JoinTripPage.jsx';
import TripLobbyPage from './pages/TripLobbyPage.jsx';
import TripLivePage from './pages/TripLivePage.jsx';
// import SmokeCheckPage from './pages/SmokeCheckPage.jsx';

function App() {
	return (
		<BrowserRouter>
			<Routes>
				<Route path="/" element={<HomePage />} />
				<Route path="/create" element={<CreateTripPage />} />
				<Route path="/join" element={<JoinTripPage />} />
				<Route path="/lobby/:tripId" element={<TripLobbyPage />} />
				<Route path="/trip/:tripId" element={<TripLivePage />} />
				{/* <Route path="/smoke-check" element={<SmokeCheckPage />} /> */}
				<Route path="*" element={<Navigate to="/" replace />} />
			</Routes>
		</BrowserRouter>
	);
}

export default App;
