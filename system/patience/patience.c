/*
 * Gives apps more time to listen. The compositor writes to each app what happens to its windows, and
 * the library of Wayland keeps 4096 bytes for one that does not read. That is full after some 400
 * moves of the pointer. Then the library cuts the line, and the app goes on without a window that
 * anybody can see. An app does not read for a while when the memory is full, for example.
 *
 * Mutter and KWin ask for 1 MB. labwc 0.8 does not ask, so the session loads this into it, see
 * image/config/includes.chroot/usr/libexec/universal-os/session. The room is only taken when it is needed.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stddef.h>
#include <stdlib.h>

struct wl_display;

#define ROOM ((size_t)1 << 20)

__attribute__((visibility("default"))) struct wl_display *wl_display_create(void) {
  struct wl_display *(*create)(void) = (struct wl_display * (*)(void)) dlsym(RTLD_NEXT, "wl_display_create");
  void (*set_room)(struct wl_display *, size_t) =
      (void (*)(struct wl_display *, size_t))dlsym(RTLD_NEXT, "wl_display_set_default_max_buffer_size");
  /* Only the compositor needs this, and not what it starts. */
  unsetenv("LD_PRELOAD");
  struct wl_display *display = create ? create() : NULL;
  if (display && set_room) set_room(display, ROOM);
  return display;
}
