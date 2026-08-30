import { gql } from '@apollo/client';

export const REGISTER = gql`
  mutation Register($email: String!, $password: String!, $name: String!) {
    register(email: $email, password: $password, name: $name) {
      token
      user { id email name }
    }
  }
`;

export const LOGIN = gql`
  mutation Login($email: String!, $password: String!) {
    login(email: $email, password: $password) {
      token
      user { id email name }
    }
  }
`;

export const ME = gql`
  query Me {
    me { id email name }
  }
`;

export const BOARDS = gql`
  query Boards {
    boards { id name createdAt }
  }
`;

export const CREATE_BOARD = gql`
  mutation CreateBoard($name: String!) {
    createBoard(name: $name) { id name }
  }
`;

export const BOARD = gql`
  query Board($id: ID!) {
    board(id: $id) {
      id
      name
      columns {
        id
        name
        position
        cards { id title description position }
      }
    }
  }
`;

export const CREATE_COLUMN = gql`
  mutation CreateColumn($boardId: ID!, $name: String!) {
    createColumn(boardId: $boardId, name: $name) { id name position }
  }
`;

export const CREATE_CARD = gql`
  mutation CreateCard($columnId: ID!, $title: String!, $description: String) {
    createCard(columnId: $columnId, title: $title, description: $description) {
      id title description position
    }
  }
`;

export const MOVE_CARD = gql`
  mutation MoveCard($cardId: ID!, $columnId: ID!, $prevCardId: ID, $nextCardId: ID) {
    moveCard(cardId: $cardId, columnId: $columnId, prevCardId: $prevCardId, nextCardId: $nextCardId) {
      id
      position
      column { id }
    }
  }
`;

export const DELETE_CARD = gql`
  mutation DeleteCard($cardId: ID!) {
    deleteCard(cardId: $cardId)
  }
`;

export const CARD_MOVED_SUB = gql`
  subscription CardMoved($boardId: ID!) {
    cardMoved(boardId: $boardId) {
      card { id title position }
      fromColumnId
      toColumnId
    }
  }
`;

export const CARD_CREATED_SUB = gql`
  subscription CardCreated($boardId: ID!) {
    cardCreated(boardId: $boardId) { id title }
  }
`;

export const COLUMN_CREATED_SUB = gql`
  subscription ColumnCreated($boardId: ID!) {
    columnCreated(boardId: $boardId) { id name }
  }
`;

export const CARD_DELETED_SUB = gql`
  subscription CardDeleted($boardId: ID!) {
    cardDeleted(boardId: $boardId)
  }
`;
