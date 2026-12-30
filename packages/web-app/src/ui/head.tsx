import { createContext, useContext, type ReactNode } from 'react';
import { useCommands, type Offer } from '../lib/commands.js';
import { usePhone } from '../lib/phone.js';
import { go } from '../lib/router.js';
import type { Glyph } from './icon.js';
import { Button, ButtonLink, Menu, type Look, type MenuItem } from './parts.js';

/** What the frame around the pages offers them: the menu of pages, which a phone keeps closed, and "Find a node". */
export const Frame = createContext({ menuOpen: false, toggleMenu: (): void => undefined, find: (): void => undefined });

/** Something the page can do: `to` a place, or `run`. */
export interface HeadAction {
  label: string; icon?: Glyph; look?: Look; to?: string; run?: () => void;
  off?: boolean;
  /** For one that opens and closes something below: whether it is open. */
  open?: boolean;
  /** Its icon alone, with the label as its name. */
  bare?: boolean;
  /** Has its place in the bar on a phone, as an icon. The others are in the More menu there. */
  keep?: boolean;
}

/** The bar at the top of a page: its name and what it can do. On a phone it also holds the menu button, or the way back. */
export function Head({ title, note, back, row, rowFirst, actions = [], more = [], children }: {
  title: ReactNode; note?: ReactNode;
  /** The page this one belongs to. With an icon, a wide window shows it as well. */
  back?: { to: string; label: string; icon?: Glyph };
  /** Tabs or a status: beside the name, and on a phone on a line of its own. */
  row?: ReactNode; /** Right after the name, not at the end of the bar. */ rowFirst?: boolean;
  actions?: HeadAction[]; more?: MenuItem[]; children?: ReactNode;
}) {
  const phone = usePhone();
  const { menuOpen, toggleMenu } = useContext(Frame);
  const runs = ({ to, run }: HeadAction): (() => void) => run ?? (() => go(to!));
  // All of it is in the command list, too.
  useCommands(typeof title === 'string' ? title : 'This page', [
    ...actions.filter((action) => !action.off).map((action): Offer => ({ label: action.label, run: runs(action), ...(action.icon ? { icon: action.icon } : {}) })),
    ...more.flatMap(({ label, icon, disabled, run }): Offer[] => (typeof label === 'string' && !disabled ? [{ label, run, ...(icon ? { icon } : {}) }] : [])),
  ]);
  if (phone) {
    const items: MenuItem[] = [...actions.filter((action) => !action.keep).map((action) => ({ label: action.label, ...(action.icon ? { icon: action.icon } : {}), ...(action.off ? { disabled: true } : {}), run: runs(action) })), ...more];
    return (
      <>
        <header className="wa-head">
          {back ? <ButtonLink to={back.to} icon="left" label={`Back to ${back.label}`} /> : <Button icon="menu" label="Menu" aria-expanded={menuOpen} onClick={toggleMenu} />}
          <h1>{title}</h1>{children}
          {items.length > 0 && <Menu icon="more" label="More" align="right" items={items} />}
          {actions.filter((action) => action.keep).map((action) => <Button key={action.label} icon={action.icon ?? 'plus'} label={action.label} disabled={action.off} onClick={runs(action)} />)}
        </header>
        {row && <div className="wa-head-row">{row}</div>}
      </>
    );
  }
  const shown = ({ label, icon, look, to, run, bare, open, off }: HeadAction): ReactNode => {
    const words = bare ? undefined : label;
    return to !== undefined ? <ButtonLink key={label} to={to} icon={icon} look={look} {...(bare ? { label } : {})}>{words}</ButtonLink>
      : <Button key={label} icon={icon} look={look} {...(bare ? { label } : {})} aria-expanded={open} disabled={off} onClick={run}>{words}</Button>;
  };
  return (
    <header className="wa-head">
      {back?.icon && <ButtonLink to={back.to} icon={back.icon}>{back.label}</ButtonLink>}
      <h1>{title}</h1>{rowFirst && row}{note && <span className="wa-dim">{note}</span>}<span className="wa-spring" />{!rowFirst && row}{children}
      {actions.filter((action) => action.look !== 'primary').map(shown)}
      {more.length > 0 && <Menu icon="more" label="More" align="right" items={more} />}
      {actions.filter((action) => action.look === 'primary').map(shown)}
    </header>
  );
}
