
import type {
  Definition,
  Node,
} from "mdast";
// Shared types for update-link functionality


export interface DbEntry {
  id: string;
  path: string;
  handle?: string | null;
}

export type UpdatesMap = Record<string, string>;

export interface ProcessOptions {
  includePlaceholders?: boolean;
}

// The info we return about each reference
export interface RefInfo {
  title: string;             // Always present (fallback if needed)
  handle: string  // Optional, matches DB exactly
  url: string;
}

// The map of refId → info
export type RefInfoMap = Record<string, RefInfo>;


export interface RefUsage {
  ref: string;
  title: string | null;
  node: Node;
}

export interface RefDefinition {
  ref: string;
  url: string;
  title: string | null;
  node: Definition;
}

export interface RefResult {
  usages: RefUsage[];
  definitions: RefDefinition[];
}