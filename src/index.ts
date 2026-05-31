import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectListParams, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-dockerhub-repositories";
const VERSION = "0.1.0";
const SUBJECT_KIND = "dockerhub.repository";
const DEFAULT_API_URL = "https://hub.docker.com";
const DEFAULT_QUERY = "postgres";

interface Config {
  apiBaseUrl: string;
  token?: string;
  query: string;
  localQuery?: string;
  namespace?: string;
  official?: boolean;
  automated?: boolean;
  limit: number;
}

interface DockerHubCategory {
  name?: string;
  slug?: string;
}

interface DockerHubRepository {
  namespace?: string;
  name?: string;
  repo_name?: string;
  repository_type?: string;
  status?: number;
  status_description?: string;
  short_description?: string;
  description?: string;
  full_description?: string;
  star_count?: number;
  pull_count?: number;
  last_updated?: string;
  date_registered?: string;
  is_private?: boolean;
  is_automated?: boolean;
  is_official?: boolean;
  user?: string;
  repo_owner?: string | null;
  media_types?: string[];
  categories?: DockerHubCategory[];
  storage_size?: number;
  affiliation?: string;
  content_types?: string[];
}

interface DockerHubSearchResponse {
  count?: number;
  next?: string | null;
  previous?: string | null;
  results?: DockerHubRepository[];
}

interface ListResult {
  repositories: DockerHubRepository[];
  next_cursor: string | null;
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  return (raw ?? fallback).replace(/\/+$/, "");
}

function readPositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(value, max);
}

function readOptionalBool(raw: string | undefined): boolean | undefined {
  if (!raw) return undefined;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "y"].includes(value)) return true;
  if (["0", "false", "no", "n"].includes(value)) return false;
  return undefined;
}

function readConfig(): Config {
  return {
    apiBaseUrl: normalizeBaseUrl(optionalEnv("DOCKERHUB_API_URL"), DEFAULT_API_URL),
    token: optionalEnv("DOCKERHUB_TOKEN"),
    query: optionalEnv("DOCKERHUB_SEARCH") ?? DEFAULT_QUERY,
    localQuery: optionalEnv("DOCKERHUB_LOCAL_QUERY"),
    namespace: optionalEnv("DOCKERHUB_NAMESPACE"),
    official: readOptionalBool(optionalEnv("DOCKERHUB_OFFICIAL")),
    automated: readOptionalBool(optionalEnv("DOCKERHUB_AUTOMATED")),
    limit: readPositiveInt(optionalEnv("DOCKERHUB_LIMIT"), 25, 100),
  };
}

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function normalizeLabelValue(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9@._/-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function splitRepoName(repoName: string): { namespace: string; repository: string } {
  const [namespace, ...rest] = repoName.includes("/") ? repoName.split("/") : ["library", repoName];
  return { namespace: namespace || "library", repository: rest.join("/") || repoName };
}

function repositoryName(repository: DockerHubRepository): string {
  const repoName = repository.repo_name ?? repository.name;
  if (repoName) return repoName;
  const namespace = repository.namespace ?? repository.user ?? "library";
  return `${namespace}/unknown`;
}

function repositoryParts(repository: DockerHubRepository): { namespace: string; repository: string } {
  const fromName = splitRepoName(repositoryName(repository));
  return {
    namespace: repository.namespace ?? repository.user ?? fromName.namespace,
    repository: repository.name ?? fromName.repository,
  };
}

function repositorySubjectId(namespace: string, repository: string): string {
  return `${SUBJECT_KIND}:${encodeSegment(namespace)}:${encodeSegment(repository)}`;
}

function parseRepositorySubjectId(id: string): { namespace: string; repository: string } {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  if (!raw) throw new Error(`expected id '${SUBJECT_KIND}:<namespace>:<repository>', got '${id}'`);
  const parts = raw.split(":").map(decodeURIComponent);
  if (parts.length === 1) return splitRepoName(parts[0]!);
  if (parts.length >= 2 && parts[0] && parts[1]) return { namespace: parts[0], repository: parts.slice(1).join(":") };
  throw new Error(`expected id '${SUBJECT_KIND}:<namespace>:<repository>', got '${id}'`);
}

function toIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function nextCursor(next: string | null | undefined): string | null {
  if (!next) return null;
  try {
    const url = new URL(next);
    return url.searchParams.get("page");
  } catch {
    const match = /[?&]page=([^&]+)/.exec(next);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  }
}

function nativeStatus(repository: DockerHubRepository): string {
  if (repository.status_description) return repository.status_description;
  if (repository.is_private) return "private";
  return "active";
}

function statusFromRepository(repository: DockerHubRepository): SubjectStatus {
  const status = nativeStatus(repository).toLowerCase();
  if (status === "active") return "done";
  if (status === "inactive" || status === "deleted") return "cancelled";
  if (status === "queued" || status === "processing") return "in-progress";
  if (status === "failed" || status === "error") return "blocked";
  return "ready";
}

function priorityFromRepository(repository: DockerHubRepository): number {
  if (repository.is_official) return 1;
  const pulls = repository.pull_count ?? 0;
  const stars = repository.star_count ?? 0;
  if (pulls >= 1_000_000_000 || stars >= 10_000) return 1;
  if (pulls >= 10_000_000 || stars >= 1_000) return 2;
  if (pulls >= 100_000 || stars >= 100) return 3;
  return 4;
}

function labelsFromRepository(config: Config, repository: DockerHubRepository): string[] {
  const parts = repositoryParts(repository);
  const labels = new Set<string>(["dockerhub", "repository", nativeStatus(repository), `search:${normalizeLabelValue(config.query)}`, `namespace:${normalizeLabelValue(parts.namespace)}`]);
  if (repository.is_official) labels.add("official");
  if (repository.is_automated) labels.add("automated");
  if (repository.repository_type) labels.add(`type:${normalizeLabelValue(repository.repository_type)}`);
  for (const type of repository.media_types ?? []) labels.add(`media:${normalizeLabelValue(type)}`);
  for (const type of repository.content_types ?? []) labels.add(`content:${normalizeLabelValue(type)}`);
  for (const category of repository.categories ?? []) if (category.slug ?? category.name) labels.add(`category:${normalizeLabelValue(category.slug ?? category.name!)}`);
  return [...labels];
}

function descriptionFromRepository(repository: DockerHubRepository): string {
  return [
    repository.short_description || repository.description,
    repository.pull_count !== undefined ? `pulls:${repository.pull_count}` : undefined,
    repository.star_count !== undefined ? `stars:${repository.star_count}` : undefined,
    repository.last_updated ? `last_updated:${repository.last_updated}` : undefined,
  ].filter(Boolean).join(" | ");
}

function subjectFromRepository(config: Config, repository: DockerHubRepository, fetchedAt = new Date().toISOString()): Subject {
  const parts = repositoryParts(repository);
  const created = toIso(repository.date_registered) ?? fetchedAt;
  const updated = toIso(repository.last_updated) ?? created;
  return {
    id: repositorySubjectId(parts.namespace, parts.repository),
    kind: SUBJECT_KIND,
    title: `${parts.namespace}/${parts.repository}`,
    description: descriptionFromRepository(repository),
    status: statusFromRepository(repository),
    created_at: created,
    updated_at: updated,
    labels: labelsFromRepository(config, repository),
    assignee: repository.repo_owner ?? repository.user ?? parts.namespace,
    url: `https://hub.docker.com/r/${encodeURIComponent(parts.namespace)}/${encodeURIComponent(parts.repository)}`,
    native_status: nativeStatus(repository),
    priority: priorityFromRepository(repository),
    custom: {
      namespace: parts.namespace,
      repository: parts.repository,
      repo_name: repositoryName(repository),
      repository_type: repository.repository_type,
      status: repository.status,
      status_description: repository.status_description,
      short_description: repository.short_description,
      description: repository.description,
      full_description: repository.full_description,
      star_count: repository.star_count,
      pull_count: repository.pull_count,
      last_updated: repository.last_updated,
      date_registered: repository.date_registered,
      is_private: repository.is_private,
      is_automated: repository.is_automated,
      is_official: repository.is_official,
      user: repository.user,
      repo_owner: repository.repo_owner,
      media_types: repository.media_types,
      content_types: repository.content_types,
      categories: repository.categories,
      storage_size: repository.storage_size,
      affiliation: repository.affiliation,
      raw: repository,
    },
  };
}

function matchesFilters(config: Config, repository: DockerHubRepository, params: SubjectListParams): boolean {
  const subject = subjectFromRepository(config, repository);
  const parts = repositoryParts(repository);
  if (config.namespace && parts.namespace !== config.namespace) return false;
  if (config.official !== undefined && Boolean(repository.is_official) !== config.official) return false;
  if (config.automated !== undefined && Boolean(repository.is_automated) !== config.automated) return false;
  if (config.localQuery) {
    const needle = config.localQuery.toLowerCase();
    const haystack = [
      subject.title,
      subject.description,
      repository.short_description,
      repository.description,
      repository.full_description,
      parts.namespace,
      parts.repository,
      ...(subject.labels ?? []),
    ].join(" ").toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

class DockerHubRepositoriesClient {
  constructor(private readonly config: Config) {}

  async request<T>(path: string, params: Record<string, string | undefined> = {}): Promise<T> {
    const url = new URL(`${this.config.apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    const headers = new Headers();
    headers.set("Accept", "application/json");
    headers.set("User-Agent", `${NAME}/${VERSION} (https://github.com/launchapp-dev/${NAME}; mailto:opensource@launchapp.dev)`);
    if (this.config.token) headers.set("Authorization", `Bearer ${this.config.token}`);
    const response = await fetch(url, { headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`Docker Hub API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) as T : undefined as T;
  }

  async list(params: SubjectListParams): Promise<ListResult> {
    const body = await this.request<DockerHubSearchResponse>("/v2/search/repositories/", {
      query: this.config.query,
      page_size: String(Math.max(1, Math.min(params.limit ?? this.config.limit, this.config.limit))),
      page: params.cursor,
    });
    return { repositories: body.results ?? [], next_cursor: nextCursor(body.next) };
  }

  async get(namespace: string, repository: string): Promise<DockerHubRepository> {
    return this.request<DockerHubRepository>(`/v2/repositories/${encodeSegment(namespace)}/${encodeSegment(repository)}/`);
  }
}

function buildBackend(): SubjectBackend {
  let cached: { client: DockerHubRepositoriesClient; config: Config } | null = null;
  const runtime = (): { client: DockerHubRepositoriesClient; config: Config } => {
    if (!cached) {
      const config = readConfig();
      cached = { client: new DockerHubRepositoriesClient(config), config };
    }
    return cached;
  };
  return {
    async list(params) {
      const { client, config } = runtime();
      const result = await client.list(params);
      return {
        subjects: result.repositories.filter((repository) => matchesFilters(config, repository, params)).map((repository) => subjectFromRepository(config, repository)),
        next_cursor: result.next_cursor,
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client, config } = runtime();
      const parsed = parseRepositorySubjectId(params.id);
      return subjectFromRepository(config, await client.get(parsed.namespace, parsed.repository));
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: false,
        supports_pagination: true,
        native_status_values: ["active", "inactive", "deleted", "queued", "processing", "failed", "error", "private"],
        status_dispatch_hints: [
          { native_status: "active", status: "done" },
          { native_status: "queued", status: "in-progress" },
          { native_status: "failed", status: "blocked" },
          { native_status: "inactive", status: "cancelled" },
        ],
        custom_fields: ["namespace", "repository", "repo_name", "repository_type", "status", "status_description", "short_description", "description", "full_description", "star_count", "pull_count", "last_updated", "date_registered", "is_private", "is_automated", "is_official", "user", "repo_owner", "media_types", "content_types", "categories", "storage_size", "affiliation", "raw"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.list({ limit: 1 });
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export {
  DockerHubRepositoriesClient,
  descriptionFromRepository,
  labelsFromRepository,
  matchesFilters,
  nativeStatus,
  nextCursor,
  normalizeBaseUrl,
  parseRepositorySubjectId,
  priorityFromRepository,
  repositoryName,
  repositoryParts,
  repositorySubjectId,
  splitRepoName,
  statusFromRepository,
  subjectFromRepository,
  toIso,
};

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Docker Hub repositories subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "DOCKERHUB_SEARCH", description: `Optional Docker Hub repository search query. Defaults to ${DEFAULT_QUERY}.`, required: false },
    { name: "DOCKERHUB_NAMESPACE", description: "Optional local namespace filter.", required: false },
    { name: "DOCKERHUB_OFFICIAL", description: "Optional local official repository filter. Accepts true or false.", required: false },
    { name: "DOCKERHUB_AUTOMATED", description: "Optional local automated repository filter. Accepts true or false.", required: false },
    { name: "DOCKERHUB_LOCAL_QUERY", description: "Optional local text query applied to repository records.", required: false },
    { name: "DOCKERHUB_LIMIT", description: "Optional maximum repository count from 1 to 100. Defaults to 25.", required: false },
    { name: "DOCKERHUB_TOKEN", description: "Optional Docker Hub bearer token for private repositories or higher rate limits.", required: false, sensitive: true },
    { name: "DOCKERHUB_API_URL", description: "Optional Docker Hub API base URL. Defaults to https://hub.docker.com.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
