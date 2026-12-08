// schnipsel API v1: the types every client builds against (web UI, desktop clients, scripts, MCP).
// openapi.yaml describes the same API for tools that do not read TypeScript. A test keeps the
// server's routes and openapi.yaml in step; changes here are additive, breaking ones mean /api/v2.
//
// Conventions
// - Base path `/api/v1`. JSON in and out. Timestamps are ISO 8601 strings in UTC.
// - Auth: the browser's session cookie, or `Authorization: Bearer <token>` with a personal token or an
//   OAuth access token (see openapi.yaml for the OAuth flow and the MCP endpoint).
// - Every write is recorded as an event with `actor` (the person) and `via` (the token's name, or
//   null when the person acted in the web UI).
// - Errors are `ApiError` with a matching HTTP status.

export const API_BASE = '/api/v1'

/** The three status categories every column falls into (Jira's new / indeterminate / done). */
export type Category = 'todo' | 'doing' | 'done'
export const CATEGORIES: readonly Category[] = ['todo', 'doing', 'done']

/**
 * A column's status: a finer state than its category. Every status belongs to one category, and a
 * column's category always follows its status. The three category names are statuses too, so a
 * client that only knows categories keeps working. The list can grow: a client shows a status it
 * does not know by its category.
 */
export type ColumnStatus = 'backlog' | 'todo' | 'doing' | 'review' | 'blocked' | 'done' | 'cancelled'
export const STATUSES: Readonly<Record<ColumnStatus, { category: Category }>> = {
  backlog: { category: 'todo' },
  todo: { category: 'todo' },
  doing: { category: 'doing' },
  review: { category: 'doing' },
  blocked: { category: 'doing' },
  done: { category: 'done' },
  cancelled: { category: 'done' },
}
export const STATUS_IDS = Object.keys(STATUSES) as ColumnStatus[]

/** The status a column has when only its category is known. */
export const statusOf = (category: Category, status?: string | null): ColumnStatus =>
  status && status in STATUSES && STATUSES[status as ColumnStatus].category === category ? (status as ColumnStatus) : category

export type Priority = 'low' | 'medium' | 'high' | 'urgent'
export const PRIORITIES: readonly Priority[] = ['low', 'medium', 'high', 'urgent']

/** What a link on a card points at. `ref` is the branch name, PR URL or number, session id, or URL. */
export type LinkKind = 'branch' | 'pr' | 'session' | 'url'
export const LINK_KINDS: readonly LinkKind[] = ['branch', 'pr', 'session', 'url']

// ---------------------------------------------------------------------------------------------
// Errors

export type ErrorCode =
  | 'bad_request' // 400: the body or a parameter is invalid
  | 'unauthorized' // 401: no or an invalid session or token
  | 'forbidden' // 403: authenticated, but not allowed (not a project member, someone else's comment)
  | 'not_found' // 404
  | 'conflict' // 409: duplicate project key, non-empty column or board
  | 'internal' // 500

export interface ApiError {
  error: { code: ErrorCode; message: string }
}

// ---------------------------------------------------------------------------------------------
// People and auth

/** Someone who has logged in at least once. Agents are never people: they act through a token. */
export interface Person {
  id: number
  /** The identity provider's preferred_username. */
  username: string
  name: string
  email: string | null
  avatarUrl: string | null
}

/** GET /me */
export interface Me extends Person {
  /** The token's name when the request used a token, null for the browser session. */
  via: string | null
}

/** A personal API token. The secret itself is only returned once, by POST /tokens. */
export interface ApiToken {
  id: number
  /** Shown as `via` on everything done with the token: "desktop app", "claude". */
  name: string
  /** The first characters of the secret, to tell tokens apart: "sn_a1b2c3". */
  prefix: string
  createdAt: string
  lastUsedAt: string | null
}

export interface CreatedToken extends ApiToken {
  /** The secret. Send it as `Authorization: Bearer <token>`. Not retrievable later. */
  token: string
}

/** POST /tokens (browser session only: a token cannot mint tokens). */
export interface CreateTokenRequest {
  name: string
}

/**
 * An app connected through OAuth (an MCP client such as claude.ai, or a desktop app). Its access
 * and refresh tokens act as the person, with `via` set to `name`. DELETE revokes both.
 */
export interface Connection {
  id: number
  /** Shown as `via` on everything the app does. */
  name: string
  /** The name the app registered with. */
  clientName: string
  /** Where the app receives its codes, e.g. `https://app.example.com/callback`. */
  redirectHost: string
  createdAt: string
  lastUsedAt: string | null
}

/** GET /oauth/requests/:id: what the consent page shows before the person approves. */
export interface AuthorizationRequest {
  id: string
  clientName: string
  redirectUri: string
  /** The name the connection gets unless the person changes it. */
  suggestedName: string
  /**
   * Who is asking, in a form the app cannot fake: the host its codes go to for an https app. A
   * desktop app on a loopback address has only the name it registered with.
   */
  displayName: string
  /** The app receives its code on this computer (http on a loopback address). */
  loopback: boolean
}

/** POST /oauth/requests/:id */
export interface AuthorizationDecision {
  approve: boolean
  /** The connection's name (`via`). Defaults to `suggestedName`. */
  name?: string
}

/** Where the browser goes next: the app's redirect URI with a code, or with an error. */
export interface AuthorizationResult {
  redirect: string
}

// ---------------------------------------------------------------------------------------------
// Projects, boards, columns

export interface Project {
  id: number
  /** Key prefix of the project's cards: `SN` makes `SN-12`. 2 to 10 of A-Z and 0-9, starts with a letter. Never changes. */
  key: string
  name: string
  description: string
  createdAt: string
}

/** GET /projects lists the projects the caller is a member of, each with its boards. */
export interface ProjectWithBoards extends Project {
  boards: Board[]
}

export interface CreateProjectRequest {
  key: string
  name: string
  description?: string
}

export interface UpdateProjectRequest {
  name?: string
  description?: string
}

/** POST /projects/:key/members */
export interface AddMemberRequest {
  userId: number
}

export interface Board {
  id: number
  projectKey: string
  name: string
  position: number
}

export interface CreateBoardRequest {
  name: string
  /** Defaults to To do (todo), In progress (doing), Done (done). Each column needs category or status. */
  columns?: { name: string; category?: Category; status?: ColumnStatus }[]
}

export interface UpdateBoardRequest {
  name?: string
  /** 0-based index among the project's boards. */
  position?: number
}

export interface Column {
  id: number
  boardId: number
  name: string
  category: Category
  /** Added in 0.3.0. Its category is always `category`. */
  status: ColumnStatus
  /** 0-based, left to right. */
  position: number
}

/** Give category, status, or both (they must agree). Category alone gives the status of the same name. */
export interface CreateColumnRequest {
  name: string
  category?: Category
  status?: ColumnStatus
  /** 0-based index; omitted means rightmost. */
  position?: number
}

/**
 * status sets the category with it. category alone keeps the status if it belongs to that
 * category, else the status becomes the category's own.
 */
export interface UpdateColumnRequest {
  name?: string
  category?: Category
  status?: ColumnStatus
  /** 0-based index; the other columns shift. */
  position?: number
}

// ---------------------------------------------------------------------------------------------
// Cards

export interface Link {
  id: number
  cardKey: string
  kind: LinkKind
  /** Branch name, PR URL or number, agent session id, or the URL itself. Unique per card and kind. */
  ref: string
  url: string | null
  title: string | null
  createdBy: Person
  via: string | null
  createdAt: string
}

export interface Card {
  /** `SN-12`. Stable for the card's life. */
  key: string
  number: number
  projectKey: string
  boardId: number
  columnId: number
  /** The column's category, so a client needs no column lookup to tell open from done. */
  category: Category
  /** The column's status (added in 0.3.0). */
  status: ColumnStatus
  /** Top-level card: 0-based index in its column. Sub-task: 0-based index among its parent's sub-tasks. */
  position: number
  title: string
  /** Markdown. */
  description: string
  priority: Priority | null
  labels: string[]
  assignee: Person | null
  /** YYYY-MM-DD. */
  due: string | null
  /** Set on sub-tasks: the key of the card they belong to. */
  parentKey: string | null
  subtasks: { total: number; done: number }
  /** Items over all of the card's checklists. */
  checklist: { total: number; done: number }
  commentCount: number
  attachmentCount: number
  /** The image shown on the card in the board. */
  cover: Cover | null
  links: Link[]
  createdBy: Person
  createdAt: string
  updatedAt: string
  /** Finished and put away; hidden from the board, kept in the archive. */
  archived: boolean
  /** Thrown away; hidden everywhere except the trash. */
  trashed: boolean
}

export interface Cover {
  attachmentId: number
  /** Same-origin URL of the image (needs the session cookie or a token). */
  url: string
  width: number | null
  height: number | null
}

/** GET /cards/:key */
export interface CardDetail extends Card {
  parent: { key: string; title: string; category: Category; status: ColumnStatus } | null
  /** Sub-tasks, ordered by position. */
  children: Card[]
  attachments: Attachment[]
  checklists: Checklist[]
  /** Who is notified about changes to this card. */
  followers: Person[]
  /** Whether the caller follows the card. */
  following: boolean
}

export interface CreateCardRequest {
  /** Required unless parentKey is set, in which case the parent's board is used. */
  boardId?: number
  /** Defaults to the board's first column (or, for a sub-task, the first todo column). */
  columnId?: number
  title: string
  description?: string
  priority?: Priority | null
  labels?: string[]
  assigneeId?: number | null
  due?: string | null
  /** Makes the card a sub-task of this card (same project). */
  parentKey?: string
  /** 0-based index in the column; omitted means last. */
  position?: number
}

/** Only the fields present change. */
export interface UpdateCardRequest {
  title?: string
  description?: string
  priority?: Priority | null
  labels?: string[]
  assigneeId?: number | null
  due?: string | null
  /** null turns a sub-task into a top-level card. */
  parentKey?: string | null
  /** false restores an archived card. DELETE /cards/:key archives. */
  archived?: boolean
  /** true moves the card to the trash, false takes it out. */
  trashed?: boolean
  /** An image attachment of this card, or null for no cover. */
  coverAttachmentId?: number | null
}

/**
 * POST /cards/:key/move. Give columnId, or status or category to move to a column of that status or
 * category on the card's board ("move SN-12 to done" without knowing the board). For a category the
 * column whose status has the category's name wins, then the leftmost of the category. The column
 * must be on the card's board.
 */
export interface MoveCardRequest {
  columnId?: number
  category?: Category
  status?: ColumnStatus
  /** 0-based index among the target column's cards after the move; omitted means last. */
  position?: number
}

// ---------------------------------------------------------------------------------------------
// Board snapshot

/**
 * GET /boards/:id: everything a board view needs in one call. Subscribe to /live (or poll
 * /events) with `since=lastEventId` to stay current without missing anything in between.
 */
export interface BoardSnapshot {
  project: Project
  board: Board
  /** Left to right. */
  columns: Column[]
  /** Top-level cards that are not archived, ordered by column, then position. */
  cards: Card[]
  /** Sub-tasks of those cards. They are not shown as cards of their own. */
  subtasks: Card[]
  /** Who cards can be assigned to. */
  members: Person[]
  /** Every label used in the project. */
  labels: string[]
  /** The newest event id when the snapshot was taken. */
  lastEventId: number
  fetchedAt: string
}

// ---------------------------------------------------------------------------------------------
// Comments

export interface Comment {
  id: number
  cardKey: string
  /** Markdown. */
  body: string
  author: Person
  via: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateCommentRequest {
  body: string
}

export interface UpdateCommentRequest {
  body: string
}

// ---------------------------------------------------------------------------------------------
// Attachments
//
// POST /cards/:key/attachments?name=<file name> with the raw file as the body and its type as
// Content-Type (at most 25 MB). The first image on a card without a cover becomes its cover.

export interface Attachment {
  id: number
  cardKey: string
  name: string
  contentType: string
  /** Bytes. */
  size: number
  /** Pixel size for PNG, JPEG, GIF and WebP images, else null. */
  width: number | null
  height: number | null
  /** Shown inline (PNG, JPEG, GIF, WebP); everything else downloads. */
  image: boolean
  /** Same-origin URL of the bytes: GET /attachments/:id/content. */
  url: string
  createdBy: Person
  via: string | null
  createdAt: string
}

// ---------------------------------------------------------------------------------------------
// Checklists

export interface ChecklistItem {
  id: number
  checklistId: number
  text: string
  done: boolean
  position: number
}

export interface Checklist {
  id: number
  cardKey: string
  name: string
  position: number
  items: ChecklistItem[]
}

export interface CreateChecklistRequest {
  name: string
  position?: number
}

export interface UpdateChecklistRequest {
  name?: string
  position?: number
}

export interface CreateChecklistItemRequest {
  text: string
  done?: boolean
  /** 0-based; omitted means last. */
  position?: number
}

export interface UpdateChecklistItemRequest {
  text?: string
  done?: boolean
  position?: number
}

/** POST /cards/:key/links. Adding a link that already exists (same kind and ref) returns it unchanged with 200. */
export interface CreateLinkRequest {
  kind: LinkKind
  ref: string
  url?: string | null
  title?: string | null
}

// ---------------------------------------------------------------------------------------------
// Events

export type CardField = 'title' | 'description' | 'priority' | 'labels' | 'assignee' | 'due' | 'parent' | 'cover'

export interface FieldChange {
  field: CardField
  /** The old and new value: a string, string[], Person, or null (`parent` is the parent's key). */
  from: unknown
  to: unknown
}

export interface ColumnRef {
  id: number
  name: string
  category: Category
  status: ColumnStatus
}

/**
 * What happened. `card.*` payloads carry the card as it is after the change. Other events on a
 * card (comment, link, attachment, checklist) can change what the card shows (counts, cover)
 * without carrying the card: a client that shows the card fetches GET /cards/:key again.
 * Events are replayed as they were stored: one from before 0.3.0 carries columns, cards and
 * column refs without `status`.
 */
export type EventPayload =
  | { type: 'project.created'; project: Project }
  | { type: 'project.updated'; project: Project }
  | { type: 'member.added'; person: Person }
  | { type: 'member.removed'; person: Person }
  | { type: 'board.created'; board: Board }
  | { type: 'board.updated'; board: Board }
  | { type: 'board.deleted'; board: Board }
  | { type: 'column.created'; column: Column }
  | { type: 'column.updated'; column: Column }
  | { type: 'column.deleted'; column: Column }
  | { type: 'card.created'; card: Card }
  | { type: 'card.updated'; card: Card; changes: FieldChange[] }
  | { type: 'card.moved'; card: Card; from: ColumnRef; to: ColumnRef }
  | { type: 'card.archived'; card: Card }
  | { type: 'card.restored'; card: Card }
  | { type: 'comment.created'; comment: Comment }
  | { type: 'comment.updated'; comment: Comment }
  | { type: 'comment.deleted'; comment: Comment }
  | { type: 'card.trashed'; card: Card }
  | { type: 'link.added'; link: Link }
  | { type: 'link.removed'; link: Link }
  | { type: 'attachment.added'; attachment: Attachment }
  | { type: 'attachment.removed'; attachment: Attachment }
  | { type: 'checklist.created'; checklist: Checklist }
  | { type: 'checklist.updated'; checklist: Checklist }
  | { type: 'checklist.deleted'; checklist: Checklist }

export type EventType = EventPayload['type']

export interface EventMeta {
  /** Only grows, in commit order (there may be gaps): safe as a `since` cursor. */
  id: number
  at: string
  /** The person who did it. */
  actor: Person
  /** The token's name when an agent or script did it on the actor's behalf, else null. */
  via: string | null
  projectKey: string
  boardId: number | null
  cardKey: string | null
}

export type SchnipselEvent = EventMeta & EventPayload

/**
 * GET /events?since=<id>&project=<key>&card=<key>&limit=<n>. Oldest first, only the caller's
 * projects. `more` is true when the limit cut the list; ask again with since=lastEventId.
 */
export interface EventsPage {
  events: SchnipselEvent[]
  /** The id of the last event in `events`, or the `since` given when there were none. */
  lastEventId: number
  more: boolean
}

// ---------------------------------------------------------------------------------------------
// Live updates: WebSocket /api/v1/live[?since=<id>]
//
// The browser authenticates with its cookie (the Origin must be the app's own), other clients
// with the Authorization header. The server sends `hello` first, then every event after `since`
// (if given), then each new event as it is committed, and the caller's own notifications as
// they arrive. The server pings every 30 s.

export type LiveMessage =
  | { t: 'hello'; me: Me; lastEventId: number }
  | { t: 'event'; event: SchnipselEvent }
  | { t: 'notification'; notification: Notification }
  | CursorMessage

// ---------------------------------------------------------------------------------------------
// Live cursors
//
// A browser on a board sends `join`, then its pointer about 20 times a second. The server relays
// each position to the other people on the same board and stores nothing. Positions are anchored
// to what the pointer is over, because columns scroll on their own and folding and filters differ
// between browsers.

/**
 * Where a pointer is. Over a card: the card's key and the offset in fractions of its box. Over a
 * column: the column id, x as a fraction of its width and y in pixels from the column's top.
 */
export type CursorAt = { card: string; x: number; y: number } | { col: number; x: number; y: number }

/**
 * What the pointer drags: a card by key or a list by column id, with the pointer's offset in
 * pixels inside the dragged element, so the ghost sits under the pointer as it does for the sender.
 */
export type CursorDrag = { card: string; dx: number; dy: number } | { col: number; dx: number; dy: number }

/** Messages a client sends on /live. Anything else is ignored. */
export type LiveClientMessage =
  | { t: 'join'; boardId: number | null }
  /** `at: null` hides the pointer (it left the board). `ts` is the sender's clock in ms. */
  | { t: 'cursor'; at: CursorAt | null; drag: CursorDrag | null; ts: number }

/** A pointer relayed to the other people on the board. `sid` names the sending connection. */
export interface CursorMessage {
  t: 'cursor'
  boardId: number
  sid: number
  person: Pick<Person, 'id' | 'username' | 'name' | 'avatarUrl'>
  /** null: the pointer left the board, or its connection closed. */
  at: CursorAt | null
  drag: CursorDrag | null
  ts: number
}

// ---------------------------------------------------------------------------------------------
// Search

/** GET /search?q=<text>&project=<key>: matches a key exactly, or title and description text. */
export interface SearchResult {
  cards: Card[]
}

// ---------------------------------------------------------------------------------------------
// Following and notifications
//
// PUT /cards/:key/follow and DELETE /cards/:key/follow. Creating, being assigned to or commenting
// on a card follows it. A follower gets a notification for every event on the card, except the
// ones they did themselves in the browser (their own agents' work does notify them).

export interface Notification {
  id: number
  event: SchnipselEvent
  read: boolean
  createdAt: string
}

/** GET /notifications?unread=true&limit=<n>: newest first. */
export interface NotificationsPage {
  notifications: Notification[]
  unread: number
}

/** POST /notifications/read: the given ids, or all of the caller's. */
export interface MarkReadRequest {
  ids?: number[]
  all?: boolean
}

/** GET /boards/:id/cards?state=archived|trashed: the board's archive or trash, newest first. */
export interface CardList {
  cards: Card[]
}
