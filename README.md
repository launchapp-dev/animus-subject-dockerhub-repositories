# animus-subject-dockerhub-repositories

Docker Hub repositories subject backend plugin for Animus.

This plugin exposes Docker Hub repository search results and repository detail records as `dockerhub.repository` subjects.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-dockerhub-repositories
```

## Usage

```bash
animus subject list --kind dockerhub.repository --limit 5 --json
```

```bash
animus subject get --kind dockerhub.repository --id 'dockerhub.repository:library:postgres' --json
```

Short repository names default to the Docker Hub `library` namespace:

```bash
animus subject get --kind dockerhub.repository --id 'postgres' --json
```

## Configuration

All configuration is optional.

| Variable | Default | Description |
| --- | --- | --- |
| `DOCKERHUB_API_URL` | `https://hub.docker.com` | Docker Hub API base URL. |
| `DOCKERHUB_SEARCH` | `postgres` | Docker Hub repository search query. |
| `DOCKERHUB_NAMESPACE` | unset | Local namespace filter. |
| `DOCKERHUB_OFFICIAL` | unset | Local official repository filter. Accepts `true` or `false`. |
| `DOCKERHUB_AUTOMATED` | unset | Local automated repository filter. Accepts `true` or `false`. |
| `DOCKERHUB_LOCAL_QUERY` | unset | Local text filter over repository records. |
| `DOCKERHUB_LIMIT` | `25` | Maximum repository count from 1 to 100. |
| `DOCKERHUB_TOKEN` | unset | Optional Docker Hub bearer token for private repositories or higher rate limits. |

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run manifest
```

## Source

- Docker Hub API reference: https://docs.docker.com/reference/api/hub/latest/
- Docker Hub search endpoint: https://hub.docker.com/v2/search/repositories/
