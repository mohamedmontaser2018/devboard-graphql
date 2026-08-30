import { createContext, useContext, useState, useCallback } from 'react';
import { useMutation, useApolloClient } from '@apollo/client';
import { getToken, setToken } from './apolloClient';
import { REGISTER, LOGIN, ME } from './queries';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const client = useApolloClient();
  const [loginMutation] = useMutation(LOGIN);
  const [registerMutation] = useMutation(REGISTER);

  const hydrate = useCallback(async () => {
    if (!getToken()) {
      setReady(true);
      return;
    }
    try {
      const { data } = await client.query({ query: ME, fetchPolicy: 'network-only' });
      setUser(data.me);
    } catch (err) {
      setToken(null);
    } finally {
      setReady(true);
    }
  }, [client]);

  const login = async (email, password) => {
    const { data } = await loginMutation({ variables: { email, password } });
    setToken(data.login.token);
    setUser(data.login.user);
  };

  const register = async (email, password, name) => {
    const { data } = await registerMutation({ variables: { email, password, name } });
    setToken(data.register.token);
    setUser(data.register.user);
  };

  const logout = async () => {
    setToken(null);
    setUser(null);
    await client.clearStore();
  };

  return (
    <AuthContext.Provider value={{ user, login, register, logout, hydrate, ready }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
