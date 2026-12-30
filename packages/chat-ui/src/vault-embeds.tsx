import { createContext, useContext, type ReactNode } from 'react';

/** An embed of a node, `![[Node]]`, that stands on a line of its own. */
export interface VaultEmbed {
  /** The node it names. */
  readonly title: string;
  /** The part of it to show, as written after the `#`: a heading, or `^id` of a block. Empty for all of it. */
  readonly part: string;
}

/** How a host shows the nodes embedded in a text. Without a provider, an embed is a link to what it names. */
export interface VaultEmbeds {
  /** Whether a name is one to show here; what it leaves stays a link. */
  readonly takes: (title: string) => boolean;
  readonly render: (embed: VaultEmbed) => ReactNode;
}

const VaultEmbedContext = createContext<VaultEmbeds | null>(null);

export function VaultEmbedProvider({ embeds, children }: { embeds: VaultEmbeds | null; children: ReactNode }) {
  return <VaultEmbedContext.Provider value={embeds}>{children}</VaultEmbedContext.Provider>;
}

export const useVaultEmbeds = (): VaultEmbeds | null => useContext(VaultEmbedContext);
