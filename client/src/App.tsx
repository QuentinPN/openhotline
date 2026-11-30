import { useState } from 'react';
import { DialogHost } from './components/DialogHost';
import { Login } from './components/Login';
import { Workspace } from './components/Workspace';
import { getSession, setSession, type AuthSession } from './lib/api';
import { useBrandingKnown } from './lib/branding';

export function App() {
  const [session, setS] = useState<AuthSession | null>(getSession());
  // Page vide (fond neutre) tant que la marque n'est pas connue : jamais de nom ni de logo par défaut à la place du vrai
  if (!useBrandingKnown()) return null;

  return (
    <>
      {session ? (
        <Workspace
          session={session}
          onLogout={() => {
            setSession(null);
            setS(null);
          }}
        />
      ) : (
        <Login
          onLogin={(s) => {
            setSession(s);
            setS(s);
          }}
        />
      )}
      <DialogHost />
    </>
  );
}
