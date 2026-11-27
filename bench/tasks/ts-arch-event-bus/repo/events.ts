export type Handler<T = unknown> = (payload: T, event: string) => void;
export interface Subscription { unsubscribe(): void; }
