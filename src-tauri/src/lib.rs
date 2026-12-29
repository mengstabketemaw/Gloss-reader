#[cfg(target_os = "android")]
mod android;
mod explain;
mod gemini;
mod sources;
mod library;
mod screen;
mod settings;
mod speech;
mod sync;
mod update;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(library::Library::default())
        .manage(explain::ExplainCache::default())
        .invoke_handler(tauri::generate_handler![
            library::import_path,
            library::list_books,
            library::get_book,
            library::read_book,
            library::set_book_info,
            library::save_progress,
            library::add_note,
            library::delete_note,
            library::remove_book,
            library::save_cover,
            library::read_cover,
            library::book_paths,
            settings::get_settings,
            settings::save_settings,
            explain::explain,
            sync::sync_now,
            sync::new_sync_code,
            update::install_update,
            update::update_state,
            update::set_fullscreen,
            speech::speak,
            speech::stop_speaking,
            speech::speech_state,
            screen::keep_screen_on,
            sources::fetch_text,
            sources::fetch_image,
            sources::import_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gloss Reader");
}
