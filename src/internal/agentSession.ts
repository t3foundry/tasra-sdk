// The verifier-agent sessions this SDK authenticated, known by the session object itself.
//
// A session's endpoint, id and poll secret are plain fields a caller can read and copy into any
// object. What a caller cannot make is the object the registered agent client returned: it is
// recorded here when the client authenticates the provider, and code that sends the poll secret
// asks this record, never the fields of what it was handed.

/** What an authenticated session lets the SDK do beyond its public fields. */
export interface AgentSessionAccess {
  /**
   * Re-read the provider's live registration, as a poll of the session does, then name the
   * session's status-refresh route and the bearer it carries. Rejects when the registration is no
   * longer the one the session was opened under: nothing may be sent then.
   */
  statusRefreshTarget(signal: AbortSignal): Promise<{url: string; bearer: string}>
}

const authenticated = new WeakMap<object, AgentSessionAccess>()

/**
 * Record a session the registered agent client has just authenticated, and return it.
 * @param session The session object handed to the caller.
 * @param access What may be done with it, bound to the provider pinned at creation.
 */
export function retainAgentSession<T extends object>(session: T, access: AgentSessionAccess): T {
  authenticated.set(session, access)
  return session
}

/**
 * Let a view the SDK builds over an authenticated session stand for that session, and return it.
 * A view over anything else stands for nothing.
 * @param view The object handed to the caller in place of the session.
 * @param session The session the view was built over.
 */
export function shareAgentSession<T extends object>(view: T, session: object): T {
  const access = authenticated.get(session)
  if (access) authenticated.set(view, access)
  return view
}

/**
 * The access of an authenticated session; undefined for any other value, whatever its shape.
 * @param session The value a caller passed as its session.
 */
export function agentSessionAccess(session: unknown): AgentSessionAccess | undefined {
  return authenticated.get(session as object)
}
