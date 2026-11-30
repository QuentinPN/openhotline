# Livrables

Dossier des applis compilées par `scripts/build-livrables.sh` : `OpenHotline-Setup.exe` (Windows) et
`OpenHotline.apk` (Android). Il n'est pas suivi par Git (sauf ce fichier) : les applis standard sont publiées dans les
[releases GitHub](https://github.com/quentinpn/openhotline/releases).

Le serveur sert les fichiers présents ici sur `/api/telechargements/windows` et `/api/telechargements/android` (ex. des
applis à la marque). Un fichier absent renvoie vers la dernière release (`RELEASES_URL`). Voir [docs/INSTALLATION.md](../docs/INSTALLATION.md).
