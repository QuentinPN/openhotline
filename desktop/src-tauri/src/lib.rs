//! OpenHotline pour Windows : une fenêtre qui affiche l'appli web du serveur, avec en plus
//! - une icône près de l'horloge (la fermeture de la fenêtre ne coupe pas la ligne),
//! - le lancement au démarrage de Windows,
//! - F9 / F8 utilisables même quand une autre appli a le focus,
//! - la fenêtre qui passe au premier plan quand un appel arrive.

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Url, UserAttentionType, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

const MAIN: &str = "main";
/// Préfixe du titre de page pendant la sonnerie (posé par l'appli web, cf. Workspace.tsx)
const RINGING_PREFIX: &str = "📞";

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Config {
    server: Option<String>,
    /// F9 / F8 interceptés dans tout Windows (désactivable depuis l'icône)
    global_shortcuts: Option<bool>,
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().expect("dossier de configuration").join("config.json")
}

/// Fichier absent : réglages par défaut (premier lancement). Fichier illisible : on le traite comme
/// « déjà configuré » pour ne pas ré-activer de force le démarrage avec Windows.
fn parse_config(raw: Option<&str>) -> Config {
    match raw {
        None => Config::default(),
        Some(s) => serde_json::from_str(s).unwrap_or_else(|e| {
            log::warn!("Configuration illisible, réglages par défaut : {e}");
            Config { global_shortcuts: Some(true), ..Config::default() }
        }),
    }
}

fn load_config(app: &AppHandle) -> Config {
    parse_config(fs::read_to_string(config_path(app)).ok().as_deref())
}

fn save_config(app: &AppHandle, cfg: &Config) -> Result<(), String> {
    let path = config_path(app);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    // Écriture atomique : un arrêt en cours d'écriture ne laisse pas un fichier tronqué
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(cfg).unwrap()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// "hotline.exemple.fr" -> https://hotline.exemple.fr/ ; http n'est accepté qu'en local (tests).
/// Même règle que l'Android (mobile/android/.../WebBridge.java, setServer) : à garder identiques.
fn normalize_server(input: &str) -> Result<Url, String> {
    let raw = input.trim();
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    let url = Url::parse(&with_scheme).map_err(|_| "Adresse invalide".to_string())?;
    let local = matches!(url.host_str(), Some("localhost") | Some("127.0.0.1"));
    if url.scheme() != "https" && !local {
        return Err("L'adresse doit commencer par https://".into());
    }
    Ok(url)
}

fn show_main(app: &AppHandle) {
    log::debug!("Fenêtre affichée");
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Transmet une touche à l'appli web, comme si elle avait été tapée dans la fenêtre.
fn send_key(app: &AppHandle, key: &str) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.eval(&format!("window.dispatchEvent(new KeyboardEvent('keydown', {{ key: '{key}' }}))"));
    }
}

fn set_global_shortcuts(app: &AppHandle, enabled: bool) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if enabled {
        for code in [Code::F9, Code::F8] {
            match gs.register(Shortcut::new(None, code)) {
                Ok(()) => log::info!("Raccourci global {code:?} activé"),
                Err(e) => log::warn!("Raccourci {code:?} indisponible (utilisé par une autre appli ?) : {e}"),
            }
        }
    }
}

/// Enregistre l'adresse du serveur saisie sur la page de configuration, puis l'ouvre.
#[tauri::command]
fn set_server(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String> {
    let url = normalize_server(&url)?;
    log::info!("Serveur configuré : {url}");
    let mut cfg = load_config(&app);
    cfg.server = Some(url.to_string());
    save_config(&app, &cfg)?;
    window.navigate(url).map_err(|e| e.to_string())
}

fn create_main_window(app: &AppHandle, server: Option<Url>, start_hidden: bool) -> tauri::Result<WebviewWindow> {
    let url = match server {
        Some(u) => WebviewUrl::External(u),
        None => WebviewUrl::App("index.html".into()),
    };
    let handle = app.clone();
    let window = WebviewWindowBuilder::new(app, MAIN, url)
        .title(&app.package_info().name)
        .inner_size(1280.0, 800.0)
        .min_inner_size(380.0, 560.0)
        .visible(!start_hidden)
        // Sonnerie sans clic préalable, micro autorisé d'office (appli de confiance),
        // et pas de mise en veille de la page quand la fenêtre est cachée dans la barre des tâches.
        .additional_browser_args(concat!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection ",
            "--autoplay-policy=no-user-gesture-required ",
            "--use-fake-ui-for-media-stream ",
            "--disable-background-timer-throttling ",
            "--disable-renderer-backgrounding ",
            "--disable-backgrounding-occluded-windows"
        ))
        .on_document_title_changed(move |window, title| {
            if title.is_empty() {
                return;
            }
            let ringing = title.starts_with(RINGING_PREFIX);
            let _ = window.set_title(&title);
            if ringing {
                log::info!("Appel entrant détecté : fenêtre mise au premier plan ({title})");
                show_main(&handle);
                let _ = window.request_user_attention(Some(UserAttentionType::Critical));
            }
        })
        .build()?;
    Ok(window)
}

pub fn run() {
    tauri::Builder::default()
        // Un seul OpenHotline à la fois : relancer l'appli réaffiche la fenêtre existante
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // Journal local : %LOCALAPPDATA%\io.github.quentinpn.openhotline.desktop\logs\openhotline.log (5 fichiers de 2 Mo)
        // (les événements de la page web sont, eux, envoyés au serveur)
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([Target::new(TargetKind::LogDir { file_name: Some("openhotline".into()) }), Target::new(TargetKind::Stdout)])
                .level(log::LevelFilter::Debug)
                .max_file_size(2_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(5))
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    log::info!("Raccourci global {:?}", shortcut.key);
                    if shortcut.key == Code::F9 {
                        show_main(app);
                        send_key(app, "F9");
                    } else if shortcut.key == Code::F8 {
                        send_key(app, "F8");
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![set_server])
        .setup(|app| {
            let handle = app.handle().clone();
            log::info!("{} {} démarré", app.package_info().name, app.package_info().version);
            let mut cfg = load_config(&handle);

            // Premier lancement : démarrage avec Windows activé par défaut (une hotline doit tourner)
            if cfg.global_shortcuts.is_none() {
                cfg.global_shortcuts = Some(true);
                let _ = handle.autolaunch().enable();
                let _ = save_config(&handle, &cfg);
            }
            let shortcuts_on = cfg.global_shortcuts.unwrap_or(true);
            set_global_shortcuts(&handle, shortcuts_on);

            let server = cfg.server.as_deref().and_then(|s| normalize_server(s).ok());
            let started_by_windows = std::env::args().any(|a| a == "--minimized");
            log::info!("Serveur : {}, lancé au démarrage de Windows : {started_by_windows}", server.as_ref().map(|u| u.as_str()).unwrap_or("non configuré"));
            create_main_window(&handle, server.clone(), started_by_windows && server.is_some())?;

            // ---- Icône près de l'horloge
            // Nom du produit : celui du build (productName, cf. BRAND_NAME de scripts/build-livrables.sh)
            let name = app.package_info().name.clone();
            let open = MenuItem::with_id(app, "open", format!("Ouvrir {name}"), true, None::<&str>)?;
            let autostart = CheckMenuItem::with_id(
                app,
                "autostart",
                "Lancer au démarrage de Windows",
                true,
                handle.autolaunch().is_enabled().unwrap_or(false),
                None::<&str>,
            )?;
            let shortcuts = CheckMenuItem::with_id(app, "shortcuts", "F9 / F8 actifs partout", true, shortcuts_on, None::<&str>)?;
            let change = MenuItem::with_id(app, "server", "Changer de serveur…", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quitter (plus d'appels reçus)", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open,
                    &PredefinedMenuItem::separator(app)?,
                    &autostart,
                    &shortcuts,
                    &change,
                    &PredefinedMenuItem::separator(app)?,
                    &quit,
                ],
            )?;

            let (autostart_item, shortcuts_item) = (autostart.clone(), shortcuts.clone());
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip(&name)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "autostart" => {
                        let al = app.autolaunch();
                        let _ = if autostart_item.is_checked().unwrap_or(false) { al.enable() } else { al.disable() };
                    }
                    "shortcuts" => {
                        let on = shortcuts_item.is_checked().unwrap_or(true);
                        set_global_shortcuts(app, on);
                        let mut cfg = load_config(app);
                        cfg.global_shortcuts = Some(on);
                        let _ = save_config(app, &cfg);
                    }
                    "server" => {
                        let mut cfg = load_config(app);
                        cfg.server = None;
                        let _ = save_config(app, &cfg);
                        app.restart();
                    }
                    "quit" => {
                        log::info!("Fermeture demandée depuis l'icône");
                        app.exit(0)
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        // Fermer la fenêtre la cache seulement : la ligne reste connectée
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement d'OpenHotline");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_corrompue_ne_reactive_pas_l_autostart() {
        assert!(parse_config(None).global_shortcuts.is_none()); // premier lancement
        let c = parse_config(Some("{ pas du json"));
        assert_eq!(c.global_shortcuts, Some(true));
        assert!(c.server.is_none());
    }

    #[test]
    fn normalisation_adresse() {
        assert_eq!(normalize_server("hotline.exemple.fr").unwrap().as_str(), "https://hotline.exemple.fr/");
        assert!(normalize_server("HTTPS://a.fr").is_ok());
        assert!(normalize_server("http://a.fr").is_err());
        assert!(normalize_server("http://localhost:3000").is_ok());
    }
}
