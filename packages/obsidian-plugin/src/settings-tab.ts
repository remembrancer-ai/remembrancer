import { type App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type VaultEnginePlugin from './main.js';
import { connectEngine } from './engine/transport.js';
import { makeEngineClient } from './engine/client.js';
import { SEARCH_MODES, type SearchMode } from './search/search.js';
import { menuCharacter } from './tasks/type-menu.js';

export class VaultSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: VaultEnginePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('Engine URL')
      .setDesc('Engine’s MCP endpoint (ends in /mcp).')
      .addText((t) =>
        t
          .setPlaceholder('http://localhost:3334/mcp')
          .setValue(this.plugin.settings.engineUrl)
          .onChange(async (v) => {
            this.plugin.settings.engineUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Bearer token')
      .setDesc('A service token for Engine, from issue-service-token.ts --name obsidian-plugin.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste token')
          .setValue(this.plugin.settings.token)
          .onChange(async (v) => {
            this.plugin.settings.token = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Curator URL')
      .setDesc('Curator’s MCP endpoint (ends in /mcp). Leave the token empty to turn off Curator tools.')
      .addText((t) =>
        t
          .setPlaceholder('http://localhost:3335/mcp')
          .setValue(this.plugin.settings.curatorUrl)
          .onChange(async (v) => {
            this.plugin.settings.curatorUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Curator token (optional)')
      .setDesc('A service token for Curator, from issue-service-token.ts --name vault-obsidian --scope curate:read,curate:trigger. Leave empty to turn off Curator tools.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste curator token')
          .setValue(this.plugin.settings.curatorToken)
          .onChange(async (v) => {
            this.plugin.settings.curatorToken = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Fireworks API key')
      .setDesc('Needed for Fireworks models in chat. Reopen the chat pane after changing it.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste Fireworks API key')
          .setValue(this.plugin.settings.fireworksApiKey)
          .onChange(async (v) => {
            this.plugin.settings.fireworksApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Anthropic API key')
      .setDesc('Needed for Claude models in chat. Reopen the chat pane after changing it.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste Anthropic API key')
          .setValue(this.plugin.settings.anthropicApiKey)
          .onChange(async (v) => {
            this.plugin.settings.anthropicApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('OpenRouter API key')
      .setDesc('Needed for OpenRouter models in chat. Add models with the command "Discover models". Reopen the chat pane after changing it.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste OpenRouter API key')
          .setValue(this.plugin.settings.openrouterApiKey)
          .onChange(async (v) => {
            this.plugin.settings.openrouterApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('OpenAI API key')
      .setDesc('Needed for OpenAI models in chat. Reopen the chat pane after changing it.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste OpenAI API key')
          .setValue(this.plugin.settings.openaiApiKey)
          .onChange(async (v) => {
            this.plugin.settings.openaiApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Default search mode')
      .setDesc('How vault search ranks results.')
      .addDropdown((d) => {
        for (const { value, label } of SEARCH_MODES) d.addOption(value, label);
        d.setValue(this.plugin.settings.searchMode).onChange(async (v) => {
          this.plugin.settings.searchMode = v as SearchMode;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName('Task chips in notes')
      .setDesc('Show links to tasks as chips with a checkbox, a priority dot and the due day. Right-click a chip to set its status or priority. Works in Live Preview and Reading view, also without Engine. Chat and Boards always show them.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskChipsInNotes).onChange(async (v) => {
          this.plugin.settings.taskChipsInNotes = v;
          await this.plugin.saveSettings();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Chips for every type')
      .setDesc('Show links to nodes of every type as chips, not only tasks: the type\'s icon, and a project\'s status or a meeting\'s day. Right-click a chip to change its fields. Applies to notes, chat and Boards. Needs one connection to Engine to learn your types, then works without it.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.chipsForEveryType).onChange(async (v) => {
          this.plugin.settings.chipsForEveryType = v;
          await this.plugin.saveSettings();
          this.plugin.refreshNoteTypes();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Fuller task chips')
      .setDesc('Also show a task\'s scheduled day, a mark while it is blocked by an unfinished task, and Today, Tomorrow or Yesterday instead of the date. Applies to notes, chat and Boards. The blocked mark needs a blocked-by field in the vault map.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskChipDetails).onChange(async (v) => {
          this.plugin.settings.taskChipDetails = v;
          await this.plugin.saveSettings();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Character that gives a line a type')
      .setDesc('Type it in a note to pick one of your types: the line becomes a node of that type, with the bullets under it as its text, and a link stays in its place. With #, your types come up where Obsidian suggests tags; a word that is no type stays a tag. Leave it empty for no menu. The command "Turn line into a node…" works either way, and can have a hotkey.')
      .addText((t) =>
        t.setPlaceholder('None').setValue(this.plugin.settings.typeCharacter).onChange(async (v) => {
          const character = menuCharacter(v);
          if (character !== v) t.setValue(character);
          this.plugin.settings.typeCharacter = character;
          await this.plugin.saveSettings();
          this.plugin.refreshNoteTypes();
        }),
      );

    new Setting(containerEl)
      .setName('Task tools')
      .setDesc('Adds commands to create and edit tasks and to convert a line to a task, with buttons in the related notes panel and in the menu of a task chip. New tasks get your task type\'s folder, fields and defaults. Works without Engine after one connection. "Create the Tasks board" makes a board of task views (Today, Upcoming, Overdue and more) and needs Engine.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskTools).onChange(async (v) => {
          this.plugin.settings.taskTools = v;
          await this.plugin.saveSettings();
          if (v) this.plugin.taskSchema.refresh();
          this.plugin.redrawRelatedPanels();
        }),
      );

    new Setting(containerEl)
      .setName('Test connection')
      .setDesc('Connects to Engine and counts your nodes.')
      .addButton((b) =>
        b
          .setButtonText('Test connection')
          .setCta()
          .onClick(async () => {
            b.setDisabled(true);
            let conn;
            try {
              conn = await connectEngine(this.plugin.settings.engineUrl, this.plugin.settings.token);
              const env = await makeEngineClient(conn.call).vaultStats();
              new Notice(env.ok ? `✓ connected — ${env.data?.node_count ?? '?'} nodes` : `✗ ${env.error?.message ?? 'failed'}`);
            } catch (e) {
              new Notice(`✗ ${e instanceof Error ? e.message : String(e)}`);
            } finally {
              await conn?.close().catch(() => {});
              b.setDisabled(false);
            }
          }),
      );
  }
}
