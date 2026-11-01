# Privacy Policy - Tidyleaf Auto Refresh - Page Reload Timer

Last updated: 2026-11-01

Publisher: Tidyleaf

## Summary

This extension does not collect, sell or share personal data. We run no server and have no analytics.

## What stays on your device

Your settings (the last interval you used, whether the toolbar shows a countdown, whether your own reloads restart the countdown) and your optional license key are saved in the browser's extension storage (`storage.local`). Running timers (which tab, its interval, its title, how many reloads so far, and any page-monitor text you typed) are kept in session storage (`storage.session`) and are cleared when the browser closes. None of this is synced, and we cannot see it. Removing the extension deletes it.

## What the extension reads

Reloading a tab does not require reading it. When you open the popup or press the shortcut, the browser shares the current tab's title and address with the extension so it can label the timer.

The page monitor (a Pro feature) is off until you turn it on for a tab. At that moment Chrome asks you to let the extension read that one site. After each reload of that tab, the extension reads the page's visible text in your browser to check for the text you chose, and shows a desktop notification when it finds it (or when it disappears). The page text is compared on your device and is never stored or sent anywhere. You can withdraw the site permission at any time in Chrome's extension settings.

## Network requests

Reloading and monitoring make no network request of their own (the reload itself is your browser loading the page, as if you pressed reload). The only request the extension ever makes is the Pro license check: if you enter a license key, the key is sent to `api.polar.sh` (Polar, the payment provider that sold you the key) to confirm it is valid, about once a day. Nothing else is sent: no page addresses, page text or identifiers. Polar receives your IP address as any web request does and handles it under its own privacy policy. Without a license key the extension never contacts anyone.

## What we do not do

- No collection of browsing history, page addresses or page contents.
- No advertising, tracking, fingerprinting or analytics.
- No remote code: everything the extension runs ships inside the package.
- No sale or transfer of data to third parties.

## Changes and contact

Changes will be posted at this address with a new date. Questions: contact the publisher through the support link on the store listing.
