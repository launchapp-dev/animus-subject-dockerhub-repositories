import { describe, expect, it } from "vitest";
import {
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
} from "./index.js";

const config = {
  apiBaseUrl: "https://hub.docker.com",
  query: "postgres",
  limit: 25,
};

const repository = {
  namespace: "library",
  name: "postgres",
  repo_name: "postgres",
  repository_type: "image",
  status: 1,
  status_description: "active",
  short_description: "The PostgreSQL object-relational database system provides reliability and data integrity.",
  description: "The PostgreSQL object-relational database system provides reliability and data integrity.",
  star_count: 14917,
  pull_count: 10726279840,
  last_updated: "2026-05-21T16:07:38.369293Z",
  date_registered: "2014-06-05T20:01:35Z",
  is_private: false,
  is_automated: false,
  is_official: true,
  user: "library",
  repo_owner: null,
  media_types: ["application/vnd.oci.image.index.v1+json"],
  categories: [{ name: "Databases & storage", slug: "databases-and-storage" }],
  storage_size: 1725887853371,
};

describe("Docker Hub repository subject mapping", () => {
  it("normalizes URLs and parses ids", () => {
    expect(normalizeBaseUrl(undefined, "https://hub.docker.com")).toBe("https://hub.docker.com");
    expect(normalizeBaseUrl("https://hub.example.test/", "x")).toBe("https://hub.example.test");
    expect(splitRepoName("postgres")).toEqual({ namespace: "library", repository: "postgres" });
    expect(splitRepoName("cimg/postgres")).toEqual({ namespace: "cimg", repository: "postgres" });
    expect(repositorySubjectId("library", "postgres")).toBe("dockerhub.repository:library:postgres");
    expect(repositorySubjectId("cimg", "postgres")).toBe("dockerhub.repository:cimg:postgres");
    expect(parseRepositorySubjectId("dockerhub.repository:library:postgres")).toEqual({ namespace: "library", repository: "postgres" });
    expect(parseRepositorySubjectId("cimg/postgres")).toEqual({ namespace: "cimg", repository: "postgres" });
    expect(() => parseRepositorySubjectId("dockerhub.repository:")).toThrow(/expected id/);
  });

  it("maps repository identity", () => {
    expect(repositoryName(repository)).toBe("postgres");
    expect(repositoryParts(repository)).toEqual({ namespace: "library", repository: "postgres" });
    expect(repositoryParts({ repo_name: "cimg/postgres" })).toEqual({ namespace: "cimg", repository: "postgres" });
  });

  it("maps statuses, labels, and priority", () => {
    expect(nativeStatus(repository)).toBe("active");
    expect(statusFromRepository(repository)).toBe("done");
    expect(statusFromRepository({ ...repository, status_description: "processing" })).toBe("in-progress");
    expect(statusFromRepository({ ...repository, status_description: "failed" })).toBe("blocked");
    expect(statusFromRepository({ ...repository, status_description: "inactive" })).toBe("cancelled");
    expect(priorityFromRepository(repository)).toBe(1);
    expect(priorityFromRepository({ ...repository, is_official: false, pull_count: 20_000_000, star_count: 20 })).toBe(2);
    expect(priorityFromRepository({ ...repository, is_official: false, pull_count: 200_000, star_count: 20 })).toBe(3);
    expect(priorityFromRepository({ ...repository, is_official: false, pull_count: 20, star_count: 2 })).toBe(4);
    expect(labelsFromRepository(config, repository)).toEqual([
      "dockerhub",
      "repository",
      "active",
      "search:postgres",
      "namespace:library",
      "official",
      "type:image",
      "media:application/vnd.oci.image.index.v1-json",
      "category:databases-and-storage",
    ]);
  });

  it("applies filters, cursors, and dates", () => {
    expect(toIso("2026-05-21T16:07:38.369293Z")).toBe("2026-05-21T16:07:38.369Z");
    expect(nextCursor("https://hub.docker.com/v2/search/repositories/?page=2&page_size=2&query=postgres")).toBe("2");
    expect(nextCursor(null)).toBeNull();
    expect(matchesFilters({ ...config, namespace: "library", official: true }, repository, { labels_all: ["official"], status: ["done"], assignee: ["library"] })).toBe(true);
    expect(matchesFilters({ ...config, namespace: "cimg" }, repository, {})).toBe(false);
    expect(matchesFilters({ ...config, official: false }, repository, {})).toBe(false);
    expect(matchesFilters({ ...config, localQuery: "integrity" }, repository, {})).toBe(true);
    expect(matchesFilters(config, repository, { updated_since: "2026-06-01T00:00:00.000Z" })).toBe(false);
  });

  it("emits required Animus subject fields", () => {
    expect(descriptionFromRepository(repository)).toContain("pulls:10726279840");
    expect(subjectFromRepository(config, repository)).toMatchObject({
      id: "dockerhub.repository:library:postgres",
      kind: "dockerhub.repository",
      title: "library/postgres",
      native_status: "active",
      status: "done",
      priority: 1,
      assignee: "library",
      url: "https://hub.docker.com/r/library/postgres",
      custom: {
        namespace: "library",
        repository: "postgres",
        repo_name: "postgres",
        star_count: 14917,
        pull_count: 10726279840,
        is_official: true,
      },
    });
  });
});
