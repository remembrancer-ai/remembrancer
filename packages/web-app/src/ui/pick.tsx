import { Select, type SelectOption, type SelectProps } from '@vault/chat-ui/select';

/** One choice out of a list: the shared dropdown, as a box like the text boxes beside it. */
export function Pick<V extends string>({ className, ...rest }: SelectProps<V>) {
  return <Select {...rest} className={`wa-pick${className ? ` ${className}` : ''}`} />;
}

/** Options that read as they are stored. */
export const byName = (names: readonly string[]): SelectOption[] => names.map((name) => ({ value: name, label: name }));
/** The entry for no choice at all. */
export const none = (label = 'None'): SelectOption => ({ value: '', label });
