/*
 * Moves the windows of apps when they open, close, go into the Dock and come out of it. The
 * compositor does it itself, because only it has the window at that moment: the page would first
 * have to come in front of the apps with a picture of them, which takes a quarter of a second and
 * is not possible in every case. See "Windows of apps that move" in docs/architecture.md.
 *
 * labwc 0.8 moves nothing, so the session loads this into it, like patience.c. It listens to four
 * things that labwc tells wlroots:
 *   - a window is shown or hidden (wlr_scene_node_set_enabled on the tree of the window),
 *   - a window gets its name for the Dock (wlr_foreign_toplevel_handle_v1_create, which labwc calls
 *     right after it showed the window for the first time),
 *   - a window goes into the Dock or comes out (wlr_foreign_toplevel_handle_v1_set_minimized, which
 *     labwc calls right before it hides or shows the window),
 *   - a window comes to the front (wlr_scene_node_raise_to_top).
 * What moves is a copy of the parts of the window, with the pictures that the window had last.
 * labwc does not know about it: the window itself is hidden while a copy grows into its place, and
 * is gone already while a copy shrinks.
 *
 * Nothing of wlroots is needed to load this: every function is looked up when labwc is there, and
 * without one of them, or with another wlroots than the one this was built for, nothing moves and
 * all goes on as before. UNIVERSAL_OS_MOTION_LOG=1 makes it say what it moves, for system/motion/test.sh.
 */
#define _GNU_SOURCE
#define WLR_USE_UNSTABLE
#include <dlfcn.h>
#include <fcntl.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <wayland-server-core.h>
#include <wlr/types/wlr_foreign_toplevel_management_v1.h>
#include <wlr/types/wlr_scene.h>
#include <wlr/version.h>

#define SHOWN __attribute__((visibility("default")))
#define NAMED(number) #number
#define NAME_OF(major, minor) "libwlroots-" NAMED(major) "." NAMED(minor) ".so"
/* The parts of a window are read as this wlroots lays them out, and another one may do that differently. */
#define WLROOTS NAME_OF(WLR_VERSION_MAJOR, WLR_VERSION_MINOR)

/* Milliseconds. The way to the Dock is as long as in the page, see shell/src/shell/real-motion.js. */
#define TO_DOCK 260
#define OPENS 200
#define CLOSES 160
#define STEP 8
/*
 * A window that opens starts at this part of its size, and one that closes ends at that one, like the
 * windows of the page itself: see holdArrival in shell/src/shell/real-windows.js and showEnd in real-motion.js.
 */
#define OPENS_AT 0.86
#define CLOSES_AT 0.9
/* More windows than this do not move at once, and a window has no more parts than that. */
#define MOST 12
#define MOST_PARTS 400
/* Windows of the system that nobody sees as windows, see is_helper in system/src/windows.rs. */
#define HELPERS "universal-os-"

enum kind { OPENING, CLOSING, LEAVING, RETURNING };

struct part {
  struct wlr_scene_node *node;
  bool is_rect;
  int x, y, width, height;
  float color[4];
  float opacity;
};

struct window;

struct motion {
  struct wl_list link;
  enum kind kind;
  /* Gone when the window closed meanwhile. */
  struct window *window;
  struct wlr_scene_tree *copy;
  struct wl_listener copy_gone;
  struct part *parts;
  size_t count;
  /* What the parts cover together, from the corner of the window. */
  struct wlr_box all;
  /* Where that is at the start and at the end, from the corner of what holds the windows. */
  double from[4], to[4];
  int64_t start;
  int length;
  /* It was in front of all other windows, and stays there. */
  bool on_top;
};

struct window {
  struct wl_list link;
  struct wlr_scene_tree *tree;
  struct wlr_foreign_toplevel_handle_v1 *handle;
  struct wl_listener tree_gone, handle_gone;
  /* What labwc asked for last. While a copy grows, the tree is hidden all the same. */
  bool wanted;
  bool is_shell;
  bool to_dock, from_dock;
  struct motion *motion;
  struct wl_event_source *soon;
};

static struct {
  void (*set_enabled)(struct wlr_scene_node *, bool);
  void (*raise)(struct wlr_scene_node *);
  struct wlr_foreign_toplevel_handle_v1 *(*new_handle)(struct wlr_foreign_toplevel_manager_v1 *);
  void (*set_minimized)(struct wlr_foreign_toplevel_handle_v1 *, bool);
  void (*destroy)(struct wlr_scene_node *);
  void (*place_above)(struct wlr_scene_node *, struct wlr_scene_node *);
  void (*set_position)(struct wlr_scene_node *, int, int);
  bool (*coords)(struct wlr_scene_node *, int *, int *);
  struct wlr_scene_tree *(*new_tree)(struct wlr_scene_tree *);
  struct wlr_scene_rect *(*new_rect)(struct wlr_scene_tree *, int, int, const float[static 4]);
  void (*rect_size)(struct wlr_scene_rect *, int, int);
  void (*rect_color)(struct wlr_scene_rect *, const float[static 4]);
  struct wlr_scene_buffer *(*new_buffer)(struct wlr_scene_tree *, struct wlr_buffer *);
  void (*buffer_source)(struct wlr_scene_buffer *, const struct wlr_fbox *);
  void (*buffer_size)(struct wlr_scene_buffer *, int, int);
  void (*buffer_transform)(struct wlr_scene_buffer *, enum wl_output_transform);
  void (*buffer_opacity)(struct wlr_scene_buffer *, float);
  void (*buffer_filter)(struct wlr_scene_buffer *, enum wlr_scale_filter_mode);
} wlr;

/* 0: not looked yet, 1: all is there, -1: something is missing, so nothing moves. */
static int state;
static struct wl_list windows, motions;
static struct wl_event_loop *loop;
static struct wl_event_source *timer;
static struct window *shell;
static bool had_shell;
/* The tree that was shown last. A name for the Dock that comes right after it belongs to it. */
static struct wlr_scene_node *shown_last;
static struct wl_listener shown_last_gone;

static bool says;

static void say(const char *what, const char *app) {
  if (says) fprintf(stderr, "motion: %s %s\n", what, app);
}

static void *found(void *from, const char *name) {
  void *function = dlsym(from, name);
  if (!function) state = -1;
  return function;
}

static bool is_ready(void) {
  if (state) return state > 0;
  state = 1;
  says = getenv("UNIVERSAL_OS_MOTION_LOG") != NULL;
  void *library = dlopen(WLROOTS, RTLD_NOLOAD | RTLD_LAZY);
  if (library) dlclose(library);
  else state = -1;
  wl_list_init(&windows);
  wl_list_init(&motions);
  wl_list_init(&shown_last_gone.link);
  wlr.set_enabled = found(RTLD_NEXT, "wlr_scene_node_set_enabled");
  wlr.raise = found(RTLD_NEXT, "wlr_scene_node_raise_to_top");
  wlr.new_handle = found(RTLD_NEXT, "wlr_foreign_toplevel_handle_v1_create");
  wlr.set_minimized = found(RTLD_NEXT, "wlr_foreign_toplevel_handle_v1_set_minimized");
  wlr.destroy = found(RTLD_DEFAULT, "wlr_scene_node_destroy");
  wlr.place_above = found(RTLD_DEFAULT, "wlr_scene_node_place_above");
  wlr.set_position = found(RTLD_DEFAULT, "wlr_scene_node_set_position");
  wlr.coords = found(RTLD_DEFAULT, "wlr_scene_node_coords");
  wlr.new_tree = found(RTLD_DEFAULT, "wlr_scene_tree_create");
  wlr.new_rect = found(RTLD_DEFAULT, "wlr_scene_rect_create");
  wlr.rect_size = found(RTLD_DEFAULT, "wlr_scene_rect_set_size");
  wlr.rect_color = found(RTLD_DEFAULT, "wlr_scene_rect_set_color");
  wlr.new_buffer = found(RTLD_DEFAULT, "wlr_scene_buffer_create");
  wlr.buffer_source = found(RTLD_DEFAULT, "wlr_scene_buffer_set_source_box");
  wlr.buffer_size = found(RTLD_DEFAULT, "wlr_scene_buffer_set_dest_size");
  wlr.buffer_transform = found(RTLD_DEFAULT, "wlr_scene_buffer_set_transform");
  wlr.buffer_opacity = found(RTLD_DEFAULT, "wlr_scene_buffer_set_opacity");
  wlr.buffer_filter = found(RTLD_DEFAULT, "wlr_scene_buffer_set_filter_mode");
  say(state > 0 ? "ready for" : "not for", WLROOTS);
  return state > 0;
}

/*
 * Only the compositor needs this, and not what it starts: patience.c does the same, if it is there.
 * The page hears from here that the windows move by themselves, through the script that starts it,
 * and only when they really do. Then it moves no pictures of them over the apps.
 */
__attribute__((constructor)) static void start(void) {
  unsetenv("LD_PRELOAD");
  if (is_ready()) setenv("UNIVERSAL_OS_MOTION", "compositor", 1);
  else unsetenv("UNIVERSAL_OS_MOTION");
}

static int64_t now(void) {
  struct timespec time;
  clock_gettime(CLOCK_MONOTONIC, &time);
  return (int64_t)time.tv_sec * 1000 + time.tv_nsec / 1000000;
}

/* ---------- What the page wrote ---------- */

/*
 * The bridge writes this file for the page, see `spots` in system/src/windows.rs: "moving" or
 * "still" in the first line, and then a line for each app in the Dock with the place of its icon,
 * as left, top, width and height in ten thousandths of the page, and the name of the app.
 */
static bool read_spots(char *text, size_t room) {
  const char *folder = getenv("XDG_RUNTIME_DIR");
  char path[512];
  if (!folder || snprintf(path, sizeof(path), "%s/universal-os/spots", folder) >= (int)sizeof(path)) return false;
  int file = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  if (file < 0) return false;
  ssize_t length = read(file, text, room - 1);
  close(file);
  if (length < 0) return false;
  text[length] = 0;
  return true;
}

/* Somebody who wants less motion gets none. Without the file, all moves. */
static bool may_move(void) {
  char text[8];
  return !read_spots(text, sizeof(text)) || strncmp(text, "still", 5) != 0;
}

static bool spot_of(const char *app, long spot[4]) {
  static char text[16384];
  if (!app || !*app || !read_spots(text, sizeof(text))) return false;
  for (char *line = strchr(text, '\n'); line; line = strchr(line, '\n')) {
    char *at = ++line;
    long found[4];
    int index = 0;
    for (; index < 4; index++) {
      char *end;
      found[index] = strtol(at, &end, 10);
      if (end == at || *end != ' ') break;
      at = end + 1;
    }
    if (index < 4) continue;
    size_t length = strcspn(at, "\n");
    if (length != strlen(app) || strncmp(at, app, length) != 0) continue;
    if (found[2] <= 0 || found[3] <= 0) return false;
    memcpy(spot, found, sizeof(found));
    return true;
  }
  return false;
}

/* ---------- The parts of a window ---------- */

static bool is_copy(struct wlr_scene_node *node) {
  struct motion *motion;
  wl_list_for_each(motion, &motions, link) if (&motion->copy->node == node) return true;
  return false;
}

static void grow(struct wlr_box *all, int x, int y, int width, int height) {
  if (width <= 0 || height <= 0) return;
  if (all->width <= 0) {
    *all = (struct wlr_box){ x, y, width, height };
    return;
  }
  int right = all->x + all->width > x + width ? all->x + all->width : x + width;
  int bottom = all->y + all->height > y + height ? all->y + all->height : y + height;
  all->x = all->x < x ? all->x : x;
  all->y = all->y < y ? all->y : y;
  all->width = right - all->x;
  all->height = bottom - all->y;
}

static void add_part(struct motion *into, struct part part) {
  struct part *parts = realloc(into->parts, (into->count + 1) * sizeof(*parts));
  if (!parts) {
    wlr.destroy(part.node);
    return;
  }
  into->parts = parts;
  into->parts[into->count++] = part;
}

static struct wlr_scene_node *picture_in(struct motion *into, struct wlr_buffer *buffer, const struct wlr_fbox *source, enum wl_output_transform transform) {
  struct wlr_scene_buffer *copy = wlr.new_buffer(into->copy, buffer);
  if (!copy) return NULL;
  wlr.buffer_source(copy, source);
  wlr.buffer_transform(copy, transform);
  wlr.buffer_filter(copy, WLR_SCALE_FILTER_BILINEAR);
  return &copy->node;
}

/* The tree with what the app drew. labwc puts its own parts, the title and the edges, below it. */
static struct wlr_scene_node *content_of(struct wlr_scene_tree *window) {
  struct wlr_scene_node *child, *last = NULL;
  wl_list_for_each(child, &window->children, link) if (child->type == WLR_SCENE_NODE_TREE) last = child;
  return last;
}

/*
 * Goes through what is seen of a window, from the back to the front. With `into`, every part gets a
 * copy there. The tree of the window itself counts also while it is hidden, which is `deep` 0. So
 * does `closed`: when an app closes its window, wlroots hides what the app drew before labwc hides
 * the window, and the pictures are still there.
 */
static void gather(struct wlr_scene_node *node, int x, int y, int deep, struct wlr_scene_node *closed, struct motion *into, struct wlr_box *all) {
  bool is_closed = closed && node->type == WLR_SCENE_NODE_TREE && (node == closed || (deep == 2 && &node->parent->node == closed));
  if (deep && !node->enabled && !is_closed) return;
  if (deep) {
    x += node->x;
    y += node->y;
  }
  if (node->type == WLR_SCENE_NODE_TREE) {
    struct wlr_scene_tree *tree = wl_container_of(node, tree, node);
    struct wlr_scene_node *child;
    wl_list_for_each(child, &tree->children, link) gather(child, x, y, deep + 1, closed, into, all);
    return;
  }
  struct part part = { .x = x, .y = y, .opacity = 1 };
  if (node->type == WLR_SCENE_NODE_RECT) {
    struct wlr_scene_rect *rect = wl_container_of(node, rect, node);
    /* labwc has some that are there for the pointer only. */
    if (rect->color[3] <= 0) return;
    part.is_rect = true;
    part.width = rect->width;
    part.height = rect->height;
    memcpy(part.color, rect->color, sizeof(part.color));
  } else if (node->type == WLR_SCENE_NODE_BUFFER) {
    struct wlr_scene_buffer *buffer = wl_container_of(node, buffer, node);
    if (!buffer->buffer || buffer->opacity <= 0) return;
    part.width = buffer->dst_width > 0 ? buffer->dst_width : buffer->buffer->width;
    part.height = buffer->dst_height > 0 ? buffer->dst_height : buffer->buffer->height;
    part.opacity = buffer->opacity;
  } else {
    return;
  }
  if (part.width <= 0 || part.height <= 0) return;
  grow(all, x, y, part.width, part.height);
  if (!into || into->count >= MOST_PARTS) return;
  if (part.is_rect) {
    struct wlr_scene_rect *copy = wlr.new_rect(into->copy, part.width, part.height, part.color);
    if (!copy) return;
    part.node = &copy->node;
  } else {
    struct wlr_scene_buffer *buffer = wl_container_of(node, buffer, node);
    part.node = picture_in(into, buffer->buffer, &buffer->src_box, buffer->transform);
    if (!part.node) return;
  }
  add_part(into, part);
}

/* ---------- Moving ---------- */

static double eased(enum kind kind, double time) {
  double left = 1 - time;
  switch (kind) {
    case CLOSING: return time * time;
    case LEAVING: return time < 0.5 ? 4 * time * time * time : 1 - 4 * left * left * left;
    default: return 1 - left * left * left;
  }
}

/*
 * How much is seen. Parts of a window lie over each other, and each one gets this for itself, so
 * where two of them meet more is seen than elsewhere. That is why a window is only seen through
 * while it is small or nearly gone.
 */
static double shown_part(enum kind kind, double time) {
  bool grows = kind == OPENING || kind == RETURNING;
  double from = kind == CLOSING ? 0.4 : 0.65;
  if (grows) return time < 0.4 ? time / 0.4 : 1;
  return time < from ? 1 : 1 - (time - from) / (1 - from);
}

static void draw(struct motion *motion, double time) {
  double way = eased(motion->kind, time), alpha = shown_part(motion->kind, time);
  double box[4];
  for (int index = 0; index < 4; index++) box[index] = motion->from[index] + (motion->to[index] - motion->from[index]) * way;
  double wide = box[2] / motion->all.width, high = box[3] / motion->all.height;
  wlr.set_position(&motion->copy->node, (int)lround(box[0]), (int)lround(box[1]));
  for (size_t index = 0; index < motion->count; index++) {
    struct part *part = &motion->parts[index];
    /* To the next whole point on both sides, so that no line shows between two parts. */
    int left = (int)floor((part->x - motion->all.x) * wide), top = (int)floor((part->y - motion->all.y) * high);
    int right = (int)ceil((part->x - motion->all.x + part->width) * wide);
    int bottom = (int)ceil((part->y - motion->all.y + part->height) * high);
    int width = right > left ? right - left : 1, height = bottom > top ? bottom - top : 1;
    wlr.set_position(part->node, left, top);
    if (part->is_rect) {
      float color[4];
      for (int at = 0; at < 4; at++) color[at] = part->color[at] * (float)alpha;
      wlr.rect_size((struct wlr_scene_rect *)part->node, width, height);
      wlr.rect_color((struct wlr_scene_rect *)part->node, color);
    } else {
      wlr.buffer_size((struct wlr_scene_buffer *)part->node, width, height);
      wlr.buffer_opacity((struct wlr_scene_buffer *)part->node, part->opacity * (float)alpha);
    }
  }
}

/* Takes the copy away. A window that was hidden for it is shown, if labwc still wants that. */
static void end(struct motion *motion, bool is_kept) {
  struct window *window = motion->window;
  wl_list_remove(&motion->link);
  wl_list_remove(&motion->copy_gone.link);
  if (is_kept) wlr.destroy(&motion->copy->node);
  if (window) {
    window->motion = NULL;
    if (motion->kind == OPENING || motion->kind == RETURNING) wlr.set_enabled(&window->tree->node, window->wanted);
  }
  free(motion->parts);
  free(motion);
}

/* What held the windows went, and the copy with it. */
static void on_copy_gone(struct wl_listener *listener, void *data) {
  (void)data;
  struct motion *motion = wl_container_of(listener, motion, copy_gone);
  end(motion, false);
}

static int on_time(void *data) {
  (void)data;
  int64_t time = now();
  struct motion *motion, *next;
  wl_list_for_each_safe(motion, next, &motions, link) {
    double done = (double)(time - motion->start) / motion->length;
    if (done >= 1) end(motion, true);
    else draw(motion, done < 0 ? 0 : done);
  }
  if (!wl_list_empty(&motions)) wl_event_source_timer_update(timer, STEP);
  return 0;
}

static const char *app_of(struct window *window) {
  return window->handle && window->handle->app_id ? window->handle->app_id : "";
}

/* As the bridge sees it: the first window of all that has a name is the shell itself. */
static void find_shell(void) {
  struct window *window;
  if (had_shell) return;
  wl_list_for_each(window, &windows, link) {
    if (!*app_of(window)) continue;
    had_shell = window->is_shell = true;
    shell = window;
    return;
  }
}

/* A window without a name is none that somebody opened. */
static bool is_still(struct window *window) {
  const char *app = app_of(window);
  find_shell();
  return window->is_shell || !*app || strncmp(app, HELPERS, strlen(HELPERS)) == 0 || !may_move();
}

static bool is_in_front(struct window *window) {
  struct wlr_scene_tree *parent = window->tree->node.parent;
  for (struct wl_list *at = window->tree->node.link.next; at != &parent->children; at = at->next) {
    struct wlr_scene_node *above = wl_container_of(at, above, link);
    if (above->enabled && !is_copy(above)) return false;
  }
  return true;
}

/* Where the icon of this app is, from the corner of what holds the windows. Without one, the middle of the Dock. */
static void place_in_dock(struct window *window, double place[4], const struct wlr_box *all) {
  struct wlr_box page = { 0 };
  int x = 0, y = 0, left = 0, top = 0;
  double spot[4];
  long parts[4];
  if (shell) {
    gather(&shell->tree->node, 0, 0, 0, NULL, NULL, &page);
    wlr.coords(&shell->tree->node, &x, &y);
  }
  wlr.coords(&window->tree->node.parent->node, &left, &top);
  if (page.width > 0 && spot_of(app_of(window), parts)) {
    spot[0] = x + page.x + parts[0] * page.width / 10000.0;
    spot[1] = y + page.y + parts[1] * page.height / 10000.0;
    spot[2] = parts[2] * page.width / 10000.0;
    spot[3] = parts[3] * page.height / 10000.0;
  } else if (page.width > 0) {
    spot[0] = x + page.x + page.width / 2.0 - 24;
    spot[1] = y + page.y + page.height - 64;
    spot[2] = spot[3] = 48;
  } else {
    spot[0] = window->tree->node.x + all->x + all->width / 2.0 - 24;
    spot[1] = window->tree->node.y + all->y + all->height;
    spot[2] = spot[3] = 48;
  }
  /* The window keeps its shape on the way. */
  double size = fmin(spot[2] / all->width, spot[3] / all->height);
  place[2] = all->width * size;
  place[3] = all->height * size;
  place[0] = spot[0] + (spot[2] - place[2]) / 2 - left;
  place[1] = spot[1] + (spot[3] - place[3]) / 2 - top;
}

/* Makes the copy and starts it. Says no when there is nothing to copy, and then nothing was changed. */
static bool move(struct window *window, enum kind kind) {
  if (!loop || wl_list_length(&motions) >= MOST || is_still(window)) return false;
  struct wlr_scene_tree *parent = window->tree->node.parent;
  struct motion *motion = calloc(1, sizeof(*motion));
  if (!parent || !motion) return free(motion), false;
  bool grows = kind == OPENING || kind == RETURNING;
  /* Asked before the copy is there, which is above it. */
  motion->on_top = !grows && is_in_front(window);
  motion->copy = wlr.new_tree(parent);
  if (!motion->copy) return free(motion), false;
  gather(&window->tree->node, 0, 0, 0, kind == CLOSING ? content_of(window->tree) : NULL, motion, &motion->all);
  if (!motion->count || motion->all.width <= 0 || motion->all.height <= 0) {
    wlr.destroy(&motion->copy->node);
    free(motion->parts);
    free(motion);
    return false;
  }
  double place[4] = { window->tree->node.x + motion->all.x, window->tree->node.y + motion->all.y, motion->all.width, motion->all.height };
  double other[4];
  if (kind == LEAVING || kind == RETURNING) {
    place_in_dock(window, other, &motion->all);
  } else {
    other[2] = place[2] * (grows ? OPENS_AT : CLOSES_AT);
    other[3] = place[3] * (grows ? OPENS_AT : CLOSES_AT);
    other[0] = place[0] + (place[2] - other[2]) / 2;
    other[1] = place[1] + (place[3] - other[3]) / 2;
  }
  memcpy(motion->from, grows ? other : place, sizeof(place));
  memcpy(motion->to, grows ? place : other, sizeof(place));
  motion->kind = kind;
  motion->length = kind == OPENING ? OPENS : kind == CLOSING ? CLOSES : TO_DOCK;
  motion->start = now();
  motion->window = window;
  window->motion = motion;
  say(kind == OPENING ? "opening" : kind == CLOSING ? "closing" : kind == LEAVING ? "leaving" : "returning", app_of(window));
  motion->copy_gone.notify = on_copy_gone;
  wl_signal_add(&motion->copy->node.events.destroy, &motion->copy_gone);
  wl_list_insert(&motions, &motion->link);
  wlr.place_above(&motion->copy->node, &window->tree->node);
  draw(motion, 0);
  if (!timer) timer = wl_event_loop_add_timer(loop, on_time, NULL);
  if (timer) wl_event_source_timer_update(timer, STEP);
  return timer != NULL || (end(motion, true), false);
}

/* ---------- What labwc tells ---------- */

static struct window *window_of(struct wlr_scene_node *node) {
  struct window *window;
  wl_list_for_each(window, &windows, link) if (&window->tree->node == node) return window;
  return NULL;
}

static void stop(struct window *window) {
  if (window->soon) wl_event_source_remove(window->soon);
  window->soon = NULL;
  if (window->motion) {
    /* The tree stays as it is: who stops this decides about it. */
    struct motion *motion = window->motion;
    motion->window = NULL;
    window->motion = NULL;
    end(motion, true);
  }
}

static void on_tree_gone(struct wl_listener *listener, void *data) {
  (void)data;
  struct window *window = wl_container_of(listener, window, tree_gone);
  if (window->soon) wl_event_source_remove(window->soon);
  /* A copy that shrinks goes on without it. */
  if (window->motion) window->motion->window = NULL;
  if (shell == window) shell = NULL;
  wl_list_remove(&window->tree_gone.link);
  wl_list_remove(&window->handle_gone.link);
  wl_list_remove(&window->link);
  free(window);
}

static void on_handle_gone(struct wl_listener *listener, void *data) {
  (void)data;
  struct window *window = wl_container_of(listener, window, handle_gone);
  wl_list_remove(&window->handle_gone.link);
  wl_list_init(&window->handle_gone.link);
  window->handle = NULL;
}

/* The first picture of a window comes after labwc showed it, so the copy is made a moment later. */
static void open_soon(void *data) {
  struct window *window = data;
  window->soon = NULL;
  if (!window->wanted) return;
  if (!move(window, OPENING)) wlr.set_enabled(&window->tree->node, true);
}

static void appear(struct window *window) {
  bool returns = window->from_dock;
  window->from_dock = window->to_dock = false;
  stop(window);
  /* One that comes out of the Dock still has its pictures. */
  if (returns && move(window, RETURNING)) return;
  if (!returns && loop && !is_still(window)) {
    wlr.set_enabled(&window->tree->node, false);
    window->soon = wl_event_loop_add_idle(loop, open_soon, window);
    if (window->soon) return;
  }
  wlr.set_enabled(&window->tree->node, true);
}

static void vanish(struct window *window) {
  bool leaves = window->to_dock;
  bool was_seen = window->tree->node.enabled;
  window->from_dock = window->to_dock = false;
  stop(window);
  /* Before labwc hides it, so that it is known whether it was in front. */
  if (was_seen) move(window, leaves ? LEAVING : CLOSING);
  wlr.set_enabled(&window->tree->node, false);
}

static void on_shown_last_gone(struct wl_listener *listener, void *data) {
  (void)data;
  wl_list_remove(&listener->link);
  wl_list_init(&listener->link);
  shown_last = NULL;
}

static void remember(struct wlr_scene_node *node) {
  wl_list_remove(&shown_last_gone.link);
  wl_list_init(&shown_last_gone.link);
  shown_last = node;
  if (!node) return;
  shown_last_gone.notify = on_shown_last_gone;
  wl_signal_add(&node->events.destroy, &shown_last_gone);
}

SHOWN void wlr_scene_node_set_enabled(struct wlr_scene_node *node, bool enabled) {
  if (!is_ready()) {
    void (*next)(struct wlr_scene_node *, bool) = dlsym(RTLD_NEXT, "wlr_scene_node_set_enabled");
    if (next) next(node, enabled);
    return;
  }
  struct window *window = node->type == WLR_SCENE_NODE_TREE ? window_of(node) : NULL;
  if (!window) {
    if (enabled && !node->enabled && node->type == WLR_SCENE_NODE_TREE) remember(node);
    wlr.set_enabled(node, enabled);
    return;
  }
  if (enabled == window->wanted) {
    /* Nothing new. A tree that is hidden for its copy stays hidden. */
    bool is_hidden = window->soon || (window->motion && window->motion->kind != CLOSING && window->motion->kind != LEAVING);
    if (!is_hidden) wlr.set_enabled(node, enabled);
    return;
  }
  window->wanted = enabled;
  if (enabled) appear(window);
  else vanish(window);
}

/* Windows are in a tree for each desktop, and those are all in one tree. Parts of a window are deeper. */
static bool is_where_windows_are(struct wlr_scene_node *node) {
  if (!node->parent) return false;
  struct window *known = wl_list_empty(&windows) ? NULL : wl_container_of(windows.next, known, link);
  return !known || !known->tree->node.parent || node->parent->node.parent == known->tree->node.parent->node.parent;
}

SHOWN struct wlr_foreign_toplevel_handle_v1 *wlr_foreign_toplevel_handle_v1_create(struct wlr_foreign_toplevel_manager_v1 *manager) {
  if (!is_ready()) {
    struct wlr_foreign_toplevel_handle_v1 *(*next)(struct wlr_foreign_toplevel_manager_v1 *) =
        dlsym(RTLD_NEXT, "wlr_foreign_toplevel_handle_v1_create");
    return next ? next(manager) : NULL;
  }
  struct wlr_foreign_toplevel_handle_v1 *handle = wlr.new_handle(manager);
  struct wlr_scene_node *node = shown_last;
  remember(NULL);
  if (!handle || !node) return handle;
  if (!loop) loop = manager->event_loop;
  struct window *window = window_of(node);
  bool is_new = !window;
  if (is_new) {
    if (!is_where_windows_are(node) || !(window = calloc(1, sizeof(*window)))) return handle;
    window->tree = wl_container_of(node, window->tree, node);
    window->wanted = true;
    window->tree_gone.notify = on_tree_gone;
    wl_signal_add(&node->events.destroy, &window->tree_gone);
    wl_list_init(&window->handle_gone.link);
    wl_list_insert(windows.prev, &window->link);
  }
  wl_list_remove(&window->handle_gone.link);
  window->handle = handle;
  window->handle_gone.notify = on_handle_gone;
  wl_signal_add(&handle->events.destroy, &window->handle_gone);
  /* labwc showed it a moment ago, and nothing was drawn since. Its name comes after this. */
  if (is_new && node->enabled) {
    wlr.set_enabled(node, false);
    window->soon = wl_event_loop_add_idle(loop, open_soon, window);
    if (!window->soon) wlr.set_enabled(node, true);
  }
  return handle;
}

SHOWN void wlr_foreign_toplevel_handle_v1_set_minimized(struct wlr_foreign_toplevel_handle_v1 *handle, bool minimized) {
  if (!is_ready()) {
    void (*next)(struct wlr_foreign_toplevel_handle_v1 *, bool) = dlsym(RTLD_NEXT, "wlr_foreign_toplevel_handle_v1_set_minimized");
    if (next) next(handle, minimized);
    return;
  }
  struct window *window;
  wl_list_for_each(window, &windows, link) {
    if (window->handle != handle) continue;
    window->to_dock = minimized && window->wanted;
    window->from_dock = !minimized && !window->wanted;
  }
  wlr.set_minimized(handle, minimized);
}

SHOWN void wlr_scene_node_raise_to_top(struct wlr_scene_node *node) {
  if (!is_ready()) {
    void (*next)(struct wlr_scene_node *) = dlsym(RTLD_NEXT, "wlr_scene_node_raise_to_top");
    if (next) next(node);
    return;
  }
  wlr.raise(node);
  struct motion *motion;
  wl_list_for_each(motion, &motions, link) {
    /* A copy that grows is where its window is, and one that was in front stays in front. */
    if (motion->window && &motion->window->tree->node == node) wlr.place_above(&motion->copy->node, node);
    else if (motion->on_top && motion->copy->node.parent == node->parent && &motion->copy->node != node) wlr.raise(&motion->copy->node);
  }
}
