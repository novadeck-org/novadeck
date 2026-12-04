// A small client of GitHub's REST API, as Harness Release calls it with its tokens.

/** GitHub's answer to a request that failed: its status, and what it said. */
export class GitHubError extends Error {
  // A field of its own, not a parameter property: Node runs these scripts by stripping their
  // types, which can't turn one into code.
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type GitHub = {
  /** A JSON request; undefined for an answer with no body, as 204's. */
  readonly request: <T>(method: string, path: string, body?: unknown) => Promise<T>
  /** A request whose answer is text, as a job's log (GitHub redirects to it). */
  readonly text: (path: string) => Promise<string>
}

export const github = (
  token: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
  api = process.env.GITHUB_API_URL ?? "https://api.github.com",
): GitHub => {
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const response = await fetch(`${api}/${path.replace(/^\//, "")}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok)
      throw new GitHubError(
        response.status,
        `${method} ${path}: ${response.status} ${(await response.text()).slice(0, 500)}`,
      )
    return response
  }
  return {
    request: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const response = await call(method, path, body)
      const text = await response.text()
      return (text === "" ? undefined : JSON.parse(text)) as T
    },
    text: async (path) => (await call("GET", path)).text(),
  }
}
