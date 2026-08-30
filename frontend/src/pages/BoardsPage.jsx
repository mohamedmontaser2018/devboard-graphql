import { useState } from 'react';
import { useQuery, useMutation } from '@apollo/client';
import { Link } from 'react-router-dom';
import { BOARDS, CREATE_BOARD } from '../queries';
import { useAuth } from '../AuthContext';

export default function BoardsPage() {
  const { data, loading, error, refetch } = useQuery(BOARDS);
  const [createBoard] = useMutation(CREATE_BOARD);
  const [name, setName] = useState('');
  const { user, logout } = useAuth();

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    await createBoard({ variables: { name } });
    setName('');
    refetch();
  };

  return (
    <div className="page">
      <header className="topbar">
        <h1>DevBoard</h1>
        <div>
          <span className="muted">{user?.email}</span>
          <button onClick={logout}>Log out</button>
        </div>
      </header>

      <form onSubmit={submit} className="inline-form">
        <input placeholder="New board name" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="primary">Create board</button>
      </form>

      {loading && <p>Loading boards...</p>}
      {error && <p className="error">{error.message}</p>}

      <ul className="board-list">
        {data?.boards.map((b) => (
          <li key={b.id}>
            <Link to={`/boards/${b.id}`}>{b.name}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
