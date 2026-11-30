/** Adresse de l'API (VITE_API_URL au build ; en production : https://DOMAINE/api). Sans dépendance : utilisable partout. */
export const apiBase: string = import.meta.env?.VITE_API_URL ?? 'http://localhost:3000';
