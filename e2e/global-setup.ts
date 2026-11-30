// Démarre la pile avant les tests et renvoie son arrêt (exécuté par Playwright même si des tests échouent).
import { configureHotline } from './lib/api';
import { compose, writeStackEnv } from './stack';

/** Arrêt et suppression de la pile, volumes compris. */
const removeStack = async () => {
  await compose(['down', '-v', '--remove-orphans']);
};

export default async function globalSetup() {
  // Mot de passe administrateur transmis aux tests (les workers héritent de l'environnement)
  process.env.E2E_ADMIN_PASSWORD = writeStackEnv();
  // Restes d'un lancement interrompu : on repart de zéro
  await removeStack();
  console.log('Pile e2e : construction et démarrage (premier lancement : plusieurs minutes)…');
  try {
    // --wait : attend les healthchecks (Asterisk démarré, API connectée à la base et à l'AMI)
    await compose(['up', '-d', '--build', '--wait', '--wait-timeout', '600']);
    await configureHotline();
  } catch (e) {
    await removeStack().catch(() => {});
    throw e;
  }
  console.log('Pile e2e prête.');
  // E2E_GARDER_PILE=1 : pile laissée en place pour examiner un échec (docker compose -p openhotline-e2e logs)
  return process.env.E2E_GARDER_PILE ? undefined : removeStack;
}
