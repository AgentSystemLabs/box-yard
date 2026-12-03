// Spelling of a project's repo: what users type, what git clones and what GitHub's API calls it.
import { BadRequestError } from "./errors.js"

/** Accept `owner/name`, `github.com/owner/name`, or a full URL. Returns null for empty. */
export function normalizeRepo(repo: string | null | undefined): string | null {
  if (!repo) return null
  let r = repo.trim()
  if (!r) return null
  r = r.replace(/\.git$/, "").replace(/\/+$/, "")
  const gh = r.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)$/i)
  if (gh) return `${gh[1]}/${gh[2]}`
  if (/^[\w.-]+\/[\w.-]+$/.test(r)) return r
  if (/^(https?:\/\/|git@)/.test(r)) return r
  throw new BadRequestError(`Can't read repo "${repo}". Use owner/name or a git URL.`)
}

/** A clone URL for a normalized repo. Tokens are never put in the URL. */
export function cloneUrl(repo: string): string {
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return `https://github.com/${repo}.git`
  return repo
}

/** owner/name for GitHub repos, else null. */
export function githubSlug(repo: string | null): string | null {
  if (!repo) return null
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return repo
  const m = repo.match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i)
  return m ? `${m[1]}/${m[2]}` : null
}
