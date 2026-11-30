// Agents pilotés par le vrai client web (une session de navigateur chacun) et repères de l'interface.
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { BASE_URL } from '../stack';
import { createAgent, type Agent, type AgentSpec } from './api';
import { endAllCalls } from './sipp';

/** Un agent connecté dans son propre contexte de navigateur (stockage et WebSocket séparés). */
export class AgentPage {
  constructor(
    readonly agent: Agent,
    readonly context: BrowserContext,
    readonly page: Page,
  ) {}

  /** Sonnerie : bouton « Décrocher » de la fiche d'appel entrant */
  get ringing() {
    return this.page.getByRole('button', { name: /^Décrocher/ });
  }

  /** En communication (libellé de la fiche d'appel) */
  get inCall() {
    return this.page.getByText('En communication', { exact: true });
  }

  /** Au repos : le clavier de numérotation est affiché */
  get idle() {
    return this.page.getByLabel('Numéro à appeler');
  }

  async answer() {
    await this.ringing.click();
    await expect(this.inCall).toBeVisible();
  }

  async hangup() {
    await this.page.getByRole('button', { name: /^Raccrocher/ }).click();
  }

  /** Transfert direct par le panneau « Transférer » (choix du collègue puis confirmation). */
  async transferTo(colleague: AgentPage) {
    await this.page.getByRole('button', { name: 'Transférer' }).click();
    const panel = this.page.locator('.transfer');
    await panel.getByRole('button', { name: colleague.agent.displayName }).click();
    await panel.getByRole('button', { name: 'Transférer' }).click();
  }
}

/** Connexion par l'écran de connexion de l'appli. */
export async function login(page: Page, account: { username: string; password: string }) {
  await page.getByLabel('Identifiant').fill(account.username);
  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
}

/**
 * `connectAgents(...agents)` : crée les agents, puis connecte chacun par l'écran de connexion et attend sa ligne SIP.
 * Tous sont créés avant la première connexion : l'appli charge la liste de l'équipe à l'ouverture (transfert).
 * Sessions fermées en fin de test.
 * `isolateCalls` (automatique) : un test qui échoue en plein appel ne laisse aucun appel au suivant.
 */
export const test = base.extend<{ connectAgents: (...agents: AgentSpec[]) => Promise<AgentPage[]>; isolateCalls: void }>({
  isolateCalls: [
    async ({}, use) => {
      await use();
      await endAllCalls();
    },
    { auto: true },
  ],
  connectAgents: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    const connect = async (agent: Agent) => {
      const context = await browser.newContext({ baseURL: BASE_URL, permissions: ['microphone'] });
      contexts.push(context);
      const page = await context.newPage();
      await page.goto('/');
      await login(page, agent);
      // Pastille verte : temps réel connecté (agent « en ligne ») et softphone inscrit auprès d'Asterisk
      await expect(page.getByText('Ligne connectée')).toBeVisible();
      return new AgentPage(agent, context, page);
    };
    await use(async (...specs) => {
      const agents = await Promise.all(specs.map(createAgent));
      const pages: AgentPage[] = [];
      for (const agent of agents) pages.push(await connect(agent));
      return pages;
    });
    for (const c of contexts) await c.close();
  },
});

export { expect };
