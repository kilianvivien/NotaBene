//! The native macOS menu bar.
//!
//! The shell does not know what NotaBene's commands are. The webview sends a
//! menu description — ids, labels, accelerators, enabled state — and this
//! module turns it into an `NSMenu`; every click comes back as a
//! `notabene-menu-command` event carrying the id.
//!
//! That direction matters. The ids are the same `APP_COMMAND_IDS` the web
//! command router dispatches on (`src/lib/commands/appCommands.ts`), so the
//! menu cannot drift from the commands, and the labels arrive already
//! translated by i18next instead of needing a second FR/EN table over here.
//! Re-sending the description is also how the menu follows a language change.
//!
//! The menu-bar icon (the tray) works the same way, from its own description.
//! Its item ids carry `TRAY_PREFIX`, which is how the click handler in `lib.rs`
//! knows to bring the window forward before the command runs: a quick action
//! chosen while NotaBene is hidden has to show the note it opens.

use serde::Deserialize;
use tauri::AppHandle;

/// Emitted on every menu click. The webview routes it through the same command
/// function a keyboard shortcut or a button would call.
pub const MENU_COMMAND_EVENT: &str = "notabene-menu-command";

/// Marks a tray item's id. The rest of the id is an `AppCommandId`.
pub const TRAY_PREFIX: &str = "tray:";

/// The tray's own item that only brings the window forward.
pub const TRAY_SHOW_ID: &str = "tray:show";

const TRAY_ID: &str = "main";

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuNode {
    /// A NotaBene command. `id` is an `AppCommandId`.
    Item {
        id: String,
        label: String,
        #[cfg_attr(test, ts(optional))]
        accelerator: Option<String>,
        #[serde(default = "enabled_by_default")]
        #[cfg_attr(test, ts(optional, as = "Option<_>"))]
        enabled: bool,
    },
    /// A system role — undo, copy, minimize, quit. These must be predefined
    /// items rather than our own: the OS wires them to the responder chain,
    /// which is what makes Cmd-C work inside a text field we do not own.
    /// The tray adds one role of its own, `showWindow`.
    Predefined {
        role: String,
        #[cfg_attr(test, ts(optional))]
        label: Option<String>,
    },
    Separator,
    Submenu {
        label: String,
        items: Vec<MenuNode>,
    },
}

fn enabled_by_default() -> bool {
    true
}

/// Replace the application menu. Called once at startup and again whenever the
/// locale changes.
#[tauri::command]
pub fn menu_apply(app: AppHandle, menu: Vec<MenuNode>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        desktop::apply(&app, &menu)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, menu);
        Err("native menus are desktop-only".into())
    }
}

/// Show the menu-bar icon with this menu, replace its menu, or remove it
/// (`None`). Called at startup, on a locale change, and from Settings.
#[tauri::command]
pub fn tray_apply(app: AppHandle, menu: Option<Vec<MenuNode>>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        desktop::apply_tray(&app, menu.as_deref())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, menu);
        Err("the menu-bar icon is desktop-only".into())
    }
}

/// Whether the menu-bar icon is on screen, which is what makes closing the
/// window hide it rather than end the app.
#[cfg(desktop)]
pub fn tray_shown(app: &AppHandle) -> bool {
    app.tray_by_id(TRAY_ID).is_some()
}

#[cfg(desktop)]
mod desktop {
    use super::{MenuNode, TRAY_ID, TRAY_PREFIX, TRAY_SHOW_ID};
    use tauri::menu::{
        IsMenuItem, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
    };
    use tauri::tray::TrayIconBuilder;
    use tauri::{AppHandle, Wry};

    /// Black on transparent: macOS draws a template image in the menu bar's own
    /// colour, light or dark, and inverts it while the menu is open.
    const TRAY_ICON: tauri::image::Image<'static> =
        tauri::include_image!("./icons/tray-template.png");

    /// Whose menu an item is built for. Only the tray prefixes its ids.
    #[derive(Clone, Copy)]
    enum Surface {
        MenuBar,
        Tray,
    }

    pub fn apply(app: &AppHandle, nodes: &[MenuNode]) -> Result<(), String> {
        let mut builder = MenuBuilder::new(app);

        // macOS only accepts submenus at the top level; anything else here is a
        // bug in the description, and saying so beats rendering half a menu.
        for node in nodes {
            match node {
                MenuNode::Submenu { label, items } => {
                    let submenu = build_submenu(app, label, items)?;
                    builder = builder.item(&submenu);
                }
                _ => return Err("the menu bar accepts only submenus at its top level".into()),
            }
        }

        let menu = builder.build().map_err(|error| error.to_string())?;
        app.set_menu(menu).map_err(|error| error.to_string())?;
        Ok(())
    }

    fn build_submenu(
        app: &AppHandle,
        label: &str,
        items: &[MenuNode],
    ) -> Result<tauri::menu::Submenu<Wry>, String> {
        build_submenu_for(app, label, items, Surface::MenuBar)
    }

    fn build_submenu_for(
        app: &AppHandle,
        label: &str,
        items: &[MenuNode],
        surface: Surface,
    ) -> Result<tauri::menu::Submenu<Wry>, String> {
        let mut builder = SubmenuBuilder::new(app, label);
        for node in items {
            // Owned for the length of the loop body, so the borrow handed to
            // the builder outlives nothing.
            let item = build_item(app, node, surface)?;
            builder = builder.item(item.as_ref());
        }
        builder.build().map_err(|error| error.to_string())
    }

    fn build_item(
        app: &AppHandle,
        node: &MenuNode,
        surface: Surface,
    ) -> Result<Box<dyn IsMenuItem<Wry>>, String> {
        Ok(match node {
            MenuNode::Item {
                id,
                label,
                accelerator,
                enabled,
            } => {
                let id = match surface {
                    Surface::MenuBar => id.clone(),
                    Surface::Tray => format!("{TRAY_PREFIX}{id}"),
                };
                let mut item = MenuItemBuilder::with_id(id, label).enabled(*enabled);
                if let Some(accelerator) = accelerator {
                    item = item.accelerator(accelerator);
                }
                Box::new(item.build(app).map_err(|error| error.to_string())?)
            }
            MenuNode::Predefined { role, label } if role == "showWindow" => match surface {
                Surface::Tray => Box::new(
                    MenuItemBuilder::with_id(TRAY_SHOW_ID, label.as_deref().unwrap_or("NotaBene"))
                        .build(app)
                        .map_err(|error| error.to_string())?,
                ),
                Surface::MenuBar => return Err("showWindow belongs to the menu-bar icon".into()),
            },
            MenuNode::Predefined { role, label } => {
                Box::new(predefined(app, role, label.as_deref())?)
            }
            MenuNode::Separator => {
                Box::new(PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?)
            }
            MenuNode::Submenu { label, items } => {
                Box::new(build_submenu_for(app, label, items, surface)?)
            }
        })
    }

    pub fn apply_tray(app: &AppHandle, nodes: Option<&[MenuNode]>) -> Result<(), String> {
        let Some(nodes) = nodes else {
            // Dropping the last handle is what takes the icon off the menu bar.
            drop(app.remove_tray_by_id(TRAY_ID));
            return Ok(());
        };

        let mut builder = MenuBuilder::new(app);
        for node in nodes {
            let item = build_item(app, node, Surface::Tray)?;
            builder = builder.item(item.as_ref());
        }
        let menu = builder.build().map_err(|error| error.to_string())?;

        // Replacing the menu keeps the icon in its place in the menu bar; a
        // new icon would be added at the far left of the others.
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            return tray.set_menu(Some(menu)).map_err(|error| error.to_string());
        }
        TrayIconBuilder::with_id(TRAY_ID)
            .icon(TRAY_ICON)
            .icon_as_template(true)
            .tooltip("NotaBene")
            .menu(&menu)
            .show_menu_on_left_click(true)
            .build(app)
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    fn predefined(
        app: &AppHandle,
        role: &str,
        label: Option<&str>,
    ) -> Result<PredefinedMenuItem<Wry>, String> {
        let item = match role {
            "about" => PredefinedMenuItem::about(app, label, None),
            "services" => PredefinedMenuItem::services(app, label),
            "hide" => PredefinedMenuItem::hide(app, label),
            "hideOthers" => PredefinedMenuItem::hide_others(app, label),
            "showAll" => PredefinedMenuItem::show_all(app, label),
            "quit" => PredefinedMenuItem::quit(app, label),
            "undo" => PredefinedMenuItem::undo(app, label),
            "redo" => PredefinedMenuItem::redo(app, label),
            "cut" => PredefinedMenuItem::cut(app, label),
            "copy" => PredefinedMenuItem::copy(app, label),
            "paste" => PredefinedMenuItem::paste(app, label),
            "selectAll" => PredefinedMenuItem::select_all(app, label),
            "minimize" => PredefinedMenuItem::minimize(app, label),
            "maximize" => PredefinedMenuItem::maximize(app, label),
            "fullscreen" => PredefinedMenuItem::fullscreen(app, label),
            "closeWindow" => PredefinedMenuItem::close_window(app, label),
            "bringAllToFront" => PredefinedMenuItem::bring_all_to_front(app, label),
            other => return Err(format!("unknown predefined menu role \"{other}\"")),
        };
        item.map_err(|error| error.to_string())
    }
}
