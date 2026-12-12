# Moroland Launcher

Launcher du serveur Minecraft moddé **Moroland** (Java Edition 1.20.1, Forge). Site : https://www.moroland.fr/

*Open-source launcher for the Moroland community server. Not affiliated with Mojang or Microsoft.*

## Ce qu'il fait
- Connexion avec le compte Microsoft du joueur (un compte possédant Minecraft Java Edition est obligatoire).
- Synchronise le modpack à partir d'un `manifest.json` (vérification SHA-1), installe Java 21 et Forge.
- Gestion de la RAM, des skins et des capes, mise à jour automatique du launcher.

## Développement
```
npm ci
npm start
npm run dist
```

Publier une mise à jour du pack : `npm run manifest -- <dossier-pack> <url-pack> --version X.Y.Z`, puis pousser le dépôt du pack.

## Confidentialité
- Le launcher n'a ni publicité, ni boutique, ni statistiques.
- Le jeton de connexion reste sur le PC du joueur (`%APPDATA%\.moroland`).
- Connexions réseau : Microsoft / Xbox / Minecraft (connexion et skins), GitHub (modpack et mises à jour), sources officielles de Java, Forge et Minecraft, et le serveur Moroland.

## Signature du code (code signing policy)
Signature prévue via SignPath Foundation (demande non encore acceptée). Les installateurs actuels ne sont pas signés.
Mainteneur et validation des signatures : [@Redgiii](https://github.com/Redgiii).

## Licence
Code sous licence [MIT](LICENSE). Composants tiers : [skinview3d](https://github.com/bs-community/skinview3d) (MIT), police [Outfit](https://github.com/Outfitio/Outfit-Fonts) (SIL OFL 1.1).
Le nom et le logo « Moroland » identifient le serveur : merci de ne pas les réutiliser pour un autre projet.
