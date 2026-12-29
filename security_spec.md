# Spécification de sécurité Firestore — TanaShift

## 1. Invariants de données

1. **Identité et rôles** : un VA ne peut jamais modifier son `role`, son statut `active`, ses horaires prévus ni ses objectifs. Un compte désactivé (`active == false`) perd immédiatement tout accès en lecture/écriture sur les données opérationnelles.
2. **Isolation PII** : les documents `/users/{userId}` contenant des emails ne sont lisibles que par leur propriétaire (`request.auth.uid == userId`) ou un administrateur actif.
3. **Propriété des sessions** : un VA ne peut lire, créer ou mettre à jour que ses propres sessions (`/sessions/{sessionId}`) où `userId == request.auth.uid`.
4. **Horodatage serveur strict** : `createdAt`, `updatedAt`, `startAt`, `endAt`, `feedback.submittedAt`, et `correctedAt` doivent correspondre exactement à `request.time` lors des écritures client VA.
5. **Verrouillage des états terminaux** : une fois `status == 'ended'`, un VA ne peut plus modifier la session ni ajouter/fermer de pause. Seul un administrateur actif peut corriger une session (avec trace dans `/sessions/{sessionId}/corrections`).
6. **Intégrité relationnelle** : chaque pause (`/sessions/{sessionId}/breaks/{breakId}`), compte créé (`/createdAccounts/{accountId}`) ou post (`/postEntries/{postId}`) doit référencer une session existante appartenant au VA courant.
7. **Zéro mot de passe social** : aucun champ de mot de passe n'est autorisé dans `/createdAccounts` (vérification stricte `keys().hasOnly(...)`).
8. **Détection de doublons sans fuite PII** : `/usernameIndex/{hash}` ne contient aucun email ni nom complet d'autre VA ; aucun `list` n'est autorisé pour les VA.
9. **Suppression réservée à l'admin** : un VA ne peut supprimer aucun document dans aucune collection.
10. **Journal d'audit immuable** : seul un admin actif peut lire et créer des entrées `/auditLogs/{logId}` ; personne ne peut les modifier ou les supprimer.
11. **Liens sûrs** : le champ `link` de `/postEntries` est vide ou commence obligatoirement par `http://` ou `https://`.
12. **Clés strictes et bornes de taille** : chaque helper `isValid*` vérifie `keys().hasAll(...)`, `keys().hasOnly(...)`, les types et la taille maximale de chaque chaîne.

## 2. Les 12 charges utiles malveillantes (« Dirty Dozen »)

1. **Auto-promotion admin** : VA tente `PATCH /users/{uid}` avec `{ role: "admin" }`.
2. **Auto-réactivation** : VA désactivé (`active: false`) tente `PATCH /users/{uid}` avec `{ active: true }`.
3. **Modification d'objectifs par VA** : VA tente `PATCH /users/{uid}` avec `{ hourlyTargetAccounts: 0, hourlyTargetPosts: 0 }`.
4. **Lecture PII d'un collègue** : VA A tente `GET /users/{uidB}` ou `LIST /users`.
5. **Usurpation de session** : VA A tente `CREATE /sessions/s1` avec `{ userId: uidB }`.
6. **Falsification d'horodatage** : VA tente `CREATE /sessions/s1` avec `startAt` antérieur de 3 heures à `request.time`.
7. **Réouverture d'une session terminée** : VA tente `UPDATE /sessions/s1` (déjà `status: "ended"`) avec `{ status: "working", endAt: null }`.
8. **Injection de champ fantôme (Shadow Update)** : VA tente `CREATE /createdAccounts/a1` avec `{ ..., password: "secret", isAdmin: true }`.
9. **Lien JavaScript malveillant** : VA tente `CREATE /postEntries/p1` avec `{ link: "javascript:alert(1)" }`.
10. **Suppression par VA** : VA tente `DELETE /sessions/{id}`, `/createdAccounts/{id}` ou `/postEntries/{id}`.
11. **Liste globale non filtrée** : VA tente `LIST /sessions` ou `LIST /createdAccounts` sans filtre `userId == request.auth.uid`.
12. **ID empoisonné / chaîne géante** : VA tente `CREATE /createdAccounts/{1500_chars}` ou `username` de 5000 caractères.

Toutes ces opérations doivent être rejetées avec `PERMISSION_DENIED` par `firestore.rules`.
