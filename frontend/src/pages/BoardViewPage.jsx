import { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation } from '@apollo/client';
import {
  BOARD,
  CREATE_COLUMN,
  CREATE_CARD,
  MOVE_CARD,
  DELETE_CARD,
  CARD_MOVED_SUB,
  CARD_CREATED_SUB,
  COLUMN_CREATED_SUB,
  CARD_DELETED_SUB,
} from '../queries';

function useLiveSignal() {
  const [flash, setFlash] = useState(false);
  const trigger = () => {
    setFlash(true);
    setTimeout(() => setFlash(false), 900);
  };
  return [flash, trigger];
}

export default function BoardViewPage() {
  const { id } = useParams();
  const { data, loading, error, refetch, subscribeToMore } = useQuery(BOARD, { variables: { id } });
  const [createColumn] = useMutation(CREATE_COLUMN);
  const [createCard] = useMutation(CREATE_CARD);
  const [moveCard] = useMutation(MOVE_CARD);
  const [deleteCard] = useMutation(DELETE_CARD);
  const [columnName, setColumnName] = useState('');
  const [cardTitleByColumn, setCardTitleByColumn] = useState({});
  const [moveError, setMoveError] = useState(null);
  const [flash, triggerFlash] = useLiveSignal();
  const [lastEvent, setLastEvent] = useState(null);

  // Wire up all four subscriptions for this board. Each just triggers a
  // refetch of the board query -- the push over the WebSocket is what makes
  // this "live"; refetch-on-event is a deliberately simple (and correct)
  // way to reconcile the view rather than hand-rolling cache surgery for
  // every event shape.
  useEffect(() => {
    const unsubs = [
      subscribeToMore({
        document: CARD_MOVED_SUB,
        variables: { boardId: id },
        updateQuery: (prev, { subscriptionData }) => {
          if (!subscriptionData.data) return prev;
          setLastEvent(`cardMoved: "${subscriptionData.data.cardMoved.card.title}"`);
          triggerFlash();
          refetch();
          return prev;
        },
      }),
      subscribeToMore({
        document: CARD_CREATED_SUB,
        variables: { boardId: id },
        updateQuery: (prev, { subscriptionData }) => {
          if (!subscriptionData.data) return prev;
          setLastEvent(`cardCreated: "${subscriptionData.data.cardCreated.title}"`);
          triggerFlash();
          refetch();
          return prev;
        },
      }),
      subscribeToMore({
        document: COLUMN_CREATED_SUB,
        variables: { boardId: id },
        updateQuery: (prev, { subscriptionData }) => {
          if (!subscriptionData.data) return prev;
          setLastEvent(`columnCreated: "${subscriptionData.data.columnCreated.name}"`);
          triggerFlash();
          refetch();
          return prev;
        },
      }),
      subscribeToMore({
        document: CARD_DELETED_SUB,
        variables: { boardId: id },
        updateQuery: (prev, { subscriptionData }) => {
          if (!subscriptionData.data) return prev;
          setLastEvent('cardDeleted');
          triggerFlash();
          refetch();
          return prev;
        },
      }),
    ];
    return () => unsubs.forEach((u) => u && u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (loading) return <p className="page">Loading board...</p>;
  if (error) return <p className="page error">{error.message}</p>;
  if (!data?.board) return <p className="page">Board not found.</p>;

  const { board } = data;

  const addColumn = async (e) => {
    e.preventDefault();
    if (!columnName.trim()) return;
    await createColumn({ variables: { boardId: id, name: columnName } });
    setColumnName('');
    refetch();
  };

  const addCard = async (columnId) => {
    const title = (cardTitleByColumn[columnId] || '').trim();
    if (!title) return;
    await createCard({ variables: { columnId, title } });
    setCardTitleByColumn((s) => ({ ...s, [columnId]: '' }));
    refetch();
  };

  async function runMove(vars) {
    setMoveError(null);
    try {
      await moveCard({ variables: vars });
      await refetch();
    } catch (err) {
      const code = err.graphQLErrors?.[0]?.extensions?.code;
      if (code === 'CONFLICT') {
        setMoveError('Board changed since you last saw it -- please retry. (refreshed below)');
        await refetch();
      } else {
        setMoveError(err.message);
      }
    }
  }

  const moveWithinColumn = (column, index, direction) => {
    const cards = column.cards;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= cards.length) return;
    const card = cards[index];
    let prevCardId;
    let nextCardId;
    if (direction === 'up') {
      prevCardId = index - 2 >= 0 ? cards[index - 2].id : null;
      nextCardId = cards[index - 1].id;
    } else {
      prevCardId = cards[index + 1].id;
      nextCardId = index + 2 < cards.length ? cards[index + 2].id : null;
    }
    runMove({ cardId: card.id, columnId: column.id, prevCardId, nextCardId });
  };

  const moveToColumn = (card, targetColumn) => {
    const cards = targetColumn.cards;
    const prevCardId = cards.length ? cards[cards.length - 1].id : null;
    runMove({ cardId: card.id, columnId: targetColumn.id, prevCardId, nextCardId: null });
  };

  const removeCard = async (cardId) => {
    await deleteCard({ variables: { cardId } });
    refetch();
  };

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <Link to="/boards">&larr; Boards</Link>
          <h1>{board.name}</h1>
        </div>
        <div className={`live-indicator ${flash ? 'flash' : ''}`}>
          <span className="dot" /> live{lastEvent ? `: ${lastEvent}` : ''}
        </div>
      </header>

      {moveError && <p className="error">{moveError}</p>}

      <form onSubmit={addColumn} className="inline-form">
        <input placeholder="New column name" value={columnName} onChange={(e) => setColumnName(e.target.value)} />
        <button type="submit" className="primary">Add column</button>
      </form>

      <div className="board">
        {board.columns.map((column) => (
          <div className="column" key={column.id}>
            <h2>{column.name}</h2>
            <div className="cards">
              {column.cards.map((card, index) => (
                <div className="card-item" key={card.id}>
                  <div className="card-title">{card.title}</div>
                  {card.description && <div className="card-desc">{card.description}</div>}
                  <div className="card-actions">
                    <button disabled={index === 0} onClick={() => moveWithinColumn(column, index, 'up')} title="Move up">
                      ↑
                    </button>
                    <button
                      disabled={index === column.cards.length - 1}
                      onClick={() => moveWithinColumn(column, index, 'down')}
                      title="Move down"
                    >
                      ↓
                    </button>
                    {board.columns
                      .filter((c) => c.id !== column.id)
                      .map((c) => (
                        <button key={c.id} onClick={() => moveToColumn(card, c)} title={`Move to ${c.name}`}>
                          &rarr; {c.name}
                        </button>
                      ))}
                    <button className="danger" onClick={() => removeCard(card.id)} title="Delete card">
                      x
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <form
              className="inline-form small"
              onSubmit={(e) => {
                e.preventDefault();
                addCard(column.id);
              }}
            >
              <input
                placeholder="New card title"
                value={cardTitleByColumn[column.id] || ''}
                onChange={(e) => setCardTitleByColumn((s) => ({ ...s, [column.id]: e.target.value }))}
              />
              <button type="submit">Add card</button>
            </form>
          </div>
        ))}
      </div>
    </div>
  );
}
