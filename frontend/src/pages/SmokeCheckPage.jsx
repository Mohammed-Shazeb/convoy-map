// import { Link, useNavigate } from 'react-router-dom';
// import { ArrowLeft, CheckCircle2 } from 'lucide-react';
// import './SmokeCheckPage.css';

// const checks = [
//   'Sign in with Google from Home page.',
//   'Create a group trip and copy trip code.',
//   'Open second browser/profile, sign in, and join by code.',
//   'Host starts trip and both users auto-enter live map.',
//   'Use current location for source and verify address is filled.',
//   'Verify map first opens near your current location (not default Mumbai).',
//   'Confirm live locations update for both members every few seconds.',
// ];

// function SmokeCheckPage() {
//   const navigate = useNavigate();

//   return (
//     <main className="smoke-page page">
//       <header className="smoke-page__header">
//         <button type="button" className="smoke-page__back" onClick={() => navigate('/')}>
//           <ArrowLeft size={16} />
//         </button>
//         <h1 className="smoke-page__title">Smoke Test Checklist</h1>
//       </header>

//       <section className="smoke-page__card panel">
//         <p className="smoke-page__intro">
//           Run these quick checks after each major change to confirm trip creation, join, auth, and live map behavior.
//         </p>

//         <ul className="smoke-page__list">
//           {checks.map((item) => (
//             <li key={item} className="smoke-page__item">
//               <CheckCircle2 size={16} />
//               <span>{item}</span>
//             </li>
//           ))}
//         </ul>

//         <div className="smoke-page__actions">
//           <Link className="smoke-page__action smoke-page__action--primary" to="/create">
//             Go to Create Trip
//           </Link>
//           <Link className="smoke-page__action" to="/join">
//             Go to Join Trip
//           </Link>
//         </div>
//       </section>
//     </main>
//   );
// }

// export default SmokeCheckPage;
