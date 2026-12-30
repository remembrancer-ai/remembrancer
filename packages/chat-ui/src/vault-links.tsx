import { createContext, useContext, type ReactElement, type ReactNode } from 'react';

/** A [[wikilink]] the vault renderer shows as a preview link. */
export interface VaultLink {
  /** The note it names. */
  readonly title: string;
  /** What it shows: its alias, or the title. */
  readonly label: ReactNode;
  /** The size an embedded picture is to be shown at, as written: `300` or `300x200`. */
  readonly size?: string;
  /** Open its preview, as clicking the link does. */
  readonly open: () => void;
  /** The plain preview link. */
  readonly element: ReactElement;
}

/**
 * How a host draws a preview link (#564). The Obsidian plugin draws a link to a task as a task chip,
 * and any other link as given. Without a provider, every link is the plain preview link.
 */
export type RenderVaultLink = (link: VaultLink) => ReactNode;

const VaultLinkContext = createContext<RenderVaultLink | null>(null);

export function VaultLinkProvider({ render, children }: { render: RenderVaultLink | null; children: ReactNode }) {
  return <VaultLinkContext.Provider value={render}>{children}</VaultLinkContext.Provider>;
}

export function useRenderVaultLink(): RenderVaultLink | null {
  return useContext(VaultLinkContext);
}
