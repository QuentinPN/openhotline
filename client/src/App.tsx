import { useState } from 'react';
import { DialogHost } from './components/DialogHost';
import { Login } from './components/Login';
import { Workspace } from './components/Workspace';
import { getSession, setSession, type AuthSession } from './lib/api';

export function App() {
  const [session, setS] = useState<AuthSession | null>(getSession());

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
