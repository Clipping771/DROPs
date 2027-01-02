---
title: a WordPress plugin, theme or shop, tried in a real WordPress without a server
words: wordpress plugin theme woocommerce shortcode gutenberg block php shopify liquid
when: \bword ?press\b|\bwoo ?commerce\b|\bshortcode\b|\bgutenberg\b|\belementor\b|\bshopify\b
---
A plugin is a folder with one PHP file whose head comment holds "Plugin Name:" and "Version:"; first line after it: if (!defined('ABSPATH')) exit;
Try it in a real WordPress without PHP, database or Docker, with start_process:
npx -y -p node@24 -p @wp-playground/cli@latest wp-playground-cli server --port=9410 --login --mount=./my-plugin:/wordpress/wp-content/plugins/my-plugin --blueprint=./blueprint.json
(-p node@24 because it refuses older versions; in Git Bash on Windows set MSYS_NO_PATHCONV=1, or /wordpress is turned into a path of Windows. The first start takes some minutes, until "Ready! WordPress is running".)
blueprint.json: {"login": true, "steps": [{"step": "activatePlugin", "pluginPath": "my-plugin/my-plugin.php"}, {"step": "runPHP", "code": "<?php require '/wordpress/wp-load.php'; wp_insert_post(['post_title' => 'T', 'post_name' => 't', 'post_status' => 'publish', 'post_type' => 'page', 'post_content' => 'text [my_shortcode]']);"}]}. WooCommerce: {"step": "installPlugin", "pluginData": {"resource": "wordpress.org/plugins", "slug": "woocommerce"}}. A theme: mount into wp-content/themes and step activateTheme.
Open http://127.0.0.1:9410/?pagename=t with the browser tool. It sets a cookie and answers with a redirect to the same address: curl needs -L with -c and -b.
Safe code: out esc_html, esc_attr, esc_url, wp_kses_post; in sanitize_text_field(wp_unslash(...)); forms wp_nonce_field and check_admin_referer plus current_user_can; SQL only $wpdb->prepare; styles and scripts by wp_enqueue_*; names with a prefix of their own; texts __('..', 'my-plugin'); uninstall.php takes away what it stored.
For the user: zip with the folder at its root (Plugins, Add new, Upload). Putting it on a live site is theirs; say to try it on a copy and to make a backup first.
Shopify: a theme has layout/theme.liquid (with content_for_header and content_for_layout), templates/*.json, sections/*.liquid with {% schema %}, snippets, assets, config/settings_schema.json, locales/en.default.json. npx -y @shopify/cli@latest theme check --path theme --no-color finds missing snippets, blocking scripts and unused variables without an account: bring it to 0 errors. Seeing the shop (theme dev) needs the user's own store.
Check: the page shows the output, a form without nonce is refused, text with <script> comes out as text, and the log shows no PHP warning.
