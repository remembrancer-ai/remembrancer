import type { SettingDescriptor } from '../types.js';

export interface ChatSettings {
  defaultModel: string;
  titleModel: string;
  vizModel: string;
  maxSteps: number;
  chatSystemPrompt: string;
  chatTieringNote: string;
}

const int = (raw: string): unknown => { const n = parseInt(raw, 10); return Number.isFinite(n) ? n : raw; };

export const CHAT_DESCRIPTORS: SettingDescriptor[] = [
  { key: 'defaultModel', domain: 'chat', type: { kind: 'model-ref' },
    default: '[[Qwen 3.7 Plus]]', reload: 'next-use',
    envSeed: { var: 'MODEL' },
    description: 'Answers your chats, unless you pick another model in one.' },
  { key: 'titleModel', domain: 'chat', type: { kind: 'model-ref' },
    default: '[[GPT-OSS 120B]]', reload: 'next-use',
    envSeed: { var: 'TITLE_MODEL' },
    description: 'Names a chat after its first answer.' },
  { key: 'vizModel', domain: 'chat', type: { kind: 'model-ref' },
    default: '[[GPT-OSS 120B]]', reload: 'next-use',
    description: 'Turns a request in plain words into a view or a board.' },
  { key: 'maxSteps', domain: 'chat', type: { kind: 'int', min: 1 }, default: 10, reload: 'next-use',
    envSeed: { var: 'MAX_STEPS', parse: int },
    description: 'Most times the model may look something up or make a change before it must answer.' },
  { key: 'chatSystemPrompt', domain: 'chat', type: { kind: 'text' }, default: '', reload: 'next-use',
    description: 'Replaces the built-in instructions for chat.' },
  { key: 'chatTieringNote', domain: 'chat', type: { kind: 'text' }, default: '', reload: 'next-use',
    description: 'Replaces the built-in note that tells the model how to load more tools.' },
];
