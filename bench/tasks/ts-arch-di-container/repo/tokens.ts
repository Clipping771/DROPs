export type Lifetime = 'singleton' | 'transient';
export interface Token<T> { readonly name: string; readonly __type?: T; }
export function createToken<T>(name: string): Token<T> { return { name }; }
