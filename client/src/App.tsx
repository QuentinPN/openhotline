import { useState } from 'react';
import { Login } from './components/Login';
import { Workspace } from './components/Workspace';
import { getSession, setSession, type AuthSession } from './lib/api';

export function App() {
  const [session, setS] = useState<AuthSession | null>(getSession());

  if (!session) {
    return (
      <Login
        onLogin={(s) => {
          setSession(s);
          setS(s);
        }}
      />
    );
  }
  return (
    <Workspace
      session={session}
      onLogout={() => {
        setSession(null);
        setS(null);
      }}
    />
  );
}
