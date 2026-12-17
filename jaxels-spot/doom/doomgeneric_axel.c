// Doom on the Spot's screen: the platform layer doomgeneric asks each port for (doomgeneric.h), here for a web page.
// The page (pc-simulator/public/doom.mjs) gives the time and the keys its touch controls press, draws each frame and
// plays the sound effects. Built with tools/build_doom.py into doom.wasm. GPL-2.0, as doomgeneric
// (https://github.com/ozkl/doomgeneric). There is no music: Doom's is played on an FM synth this port does not have.
#include <stdint.h>
#include "doomkeys.h"
#include "doomgeneric.h"
#include "d_event.h"
#include "i_sound.h"
#include "m_misc.h"
#include "w_wad.h"
#include "z_zone.h"

#define FROM_PAGE(name) __attribute__((import_module("axel"), import_name(name)))
#define TO_PAGE(name) __attribute__((export_name(name)))

FROM_PAGE("draw") void page_draw(const pixel_t *pixels, int width, int height);
FROM_PAGE("ticks") uint32_t page_ticks(void);
// The next key change from the touch controls: pressed << 8 | key, or -1 with none waiting.
FROM_PAGE("key") int page_key(void);
// A sound effect: the lump as it is in the WAD (DMX: 8-bit samples after a header), its volume 0-127 and its place
// left to right 0-254.
FROM_PAGE("sound") void page_sound(int channel, const void *lump, int length, int volume, int separation);
FROM_PAGE("sound_params") void page_sound_params(int channel, int volume, int separation);
FROM_PAGE("sound_stop") void page_sound_stop(int channel);
FROM_PAGE("sound_playing") int page_sound_playing(int channel);

void DG_Init(void) {}
void DG_DrawFrame(void) { page_draw(DG_ScreenBuffer, DOOMGENERIC_RESX, DOOMGENERIC_RESY); }
// A page cannot sleep: the game's short waits spin on the clock instead. The page runs a tick only once one is due,
// so they are brief.
void DG_SleepMs(uint32_t ms) { (void)ms; }
uint32_t DG_GetTicksMs(void) { return page_ticks(); }
int DG_GetKey(int *pressed, unsigned char *key) {
  int next = page_key();
  if (next < 0) return 0;
  *pressed = next >> 8;
  *key = next & 0xff;
  return 1;
}
void DG_SetWindowTitle(const char *title) { (void)title; }
// i_system.c asks the shell for an error box (zenity); a page has no shell.
int system(const char *command) { (void)command; return -1; }

// ---- sound effects, played by the page ----
// Settings m_config.c and i_sound.c keep for SDL's resampler, unused here.
int use_libsamplerate = 0;
float libsamplerate_scale = 0.65f;

static snddevice_t sound_devices[] = { SNDDEVICE_SB, SNDDEVICE_PAS, SNDDEVICE_GUS, SNDDEVICE_WAVEBLASTER, SNDDEVICE_SOUNDCANVAS, SNDDEVICE_AWE32 };
static boolean sound_prefix;
static boolean sound_init(boolean use_sfx_prefix) { sound_prefix = use_sfx_prefix; return true; }
static void sound_nothing(void) {}
static int sound_lump(sfxinfo_t *sfx) {
  char name[9];
  if (sfx->link) sfx = sfx->link;
  M_snprintf(name, sizeof name, sound_prefix ? "ds%s" : "%s", sfx->name);
  return W_CheckNumForName(name); // -1 for one the shareware episode lacks: it stays silent
}
static int sound_start(sfxinfo_t *sfx, int channel, int volume, int separation) {
  if (sfx->lumpnum < 0) return -1;
  page_sound(channel, W_CacheLumpNum(sfx->lumpnum, PU_STATIC), W_LumpLength(sfx->lumpnum), volume, separation);
  return channel;
}
static void sound_params(int channel, int volume, int separation) { page_sound_params(channel, volume, separation); }
static void sound_stop(int channel) { page_sound_stop(channel); }
static boolean sound_playing(int channel) { return page_sound_playing(channel) != 0; }
static void sound_cache(sfxinfo_t *sounds, int count) { (void)sounds; (void)count; }

sound_module_t DG_sound_module = {
  sound_devices, sizeof sound_devices / sizeof *sound_devices, sound_init, sound_nothing, sound_lump, sound_nothing,
  sound_params, sound_start, sound_stop, sound_playing, sound_cache,
};

static boolean music_init(void) { return true; }
static void music_nothing(void) {}
static void music_volume(int volume) { (void)volume; }
static void *music_register(void *data, int length) { (void)data; (void)length; return 0; }
static void music_handle(void *handle) { (void)handle; }
static void music_play(void *handle, boolean looping) { (void)handle; (void)looping; }
static boolean music_playing(void) { return false; }
music_module_t DG_music_module = {
  sound_devices, sizeof sound_devices / sizeof *sound_devices, music_init, music_nothing, music_volume, music_nothing,
  music_nothing, music_register, music_handle, music_play, music_nothing, music_playing, 0,
};

// ---- the page's side ----
// The page starts the game once, then runs a tick each time one is due.
TO_PAGE("start") void start(void) {
  // Straight into the first level on the middle skill: no menus to get through by touch.
  static char *argv[] = {"doom", "-iwad", "/doom1.wad", "-skill", "3", "-warp", "1", "1", 0};
  doomgeneric_Create(8, argv);
}
TO_PAGE("tick") void tick(void) { doomgeneric_Tick(); }
// Turning by a drag, as a mouse moving sideways would: the page adds up the drag between ticks and sends it before each.
TO_PAGE("turn") void turn(int dx) {
  event_t event = { ev_mouse, 0, dx, 0, 0 };
  D_PostEvent(&event);
}
