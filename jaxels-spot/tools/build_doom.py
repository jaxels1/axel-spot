"""Builds Doom for the Spot's page: doomgeneric's source (https://github.com/ozkl/doomgeneric, GPL-2.0, at the commit
below) with this project's platform layer (doom/doomgeneric_axel.c), compiled by zig to WebAssembly (wasm32-wasi) as
pc-simulator/public/doom/doom.wasm. The game's data (the shareware episode, doom1.wad) is not part of it: the Spot
downloads that itself the first time (pc-simulator/lib/doom.mjs).

Usage, from outputs/: py -3 -I jaxels-spot/tools/build_doom.py <doomgeneric source folder> <zig.exe>
The source folder is the one holding d_main.c (doomgeneric-<commit>/doomgeneric)."""
import pathlib
import shutil
import subprocess
import sys
import tempfile

COMMIT = 'e257a09527062bfb986b6e5e0780839b6cbd5b71'
HERE = pathlib.Path(__file__).resolve().parent.parent
OUT = HERE.parent / 'pc-simulator' / 'public' / 'doom' / 'doom.wasm'
# The plain build's list (doomgeneric/Makefile), less its X11 layer, plus this one.
SOURCES = '''dummy am_map doomdef doomstat dstrings d_event d_items d_iwad d_loop d_main d_mode d_net f_finale f_wipe g_game
hu_lib hu_stuff info i_cdmus i_endoom i_joystick i_scale i_sound i_system i_timer memio m_argv m_bbox m_cheat m_config
m_controls m_fixed m_menu m_misc m_random p_ceilng p_doors p_enemy p_floor p_inter p_lights p_map p_maputl p_mobj p_plats
p_pspr p_saveg p_setup p_sight p_spec p_switch p_telept p_tick p_user r_bsp r_data r_draw r_main r_plane r_segs r_sky
r_things sha1 sounds statdump st_lib st_stuff s_sound tables v_video wi_stuff w_checksum w_file w_main w_wad z_zone
w_file_stdc i_input i_video doomgeneric'''.split()


# Changes to a copy of the source, each (file, the text, what it becomes); the build stops if one no longer matches.
WIPE_LOOP = """    wipestart = I_GetTime () - 1;

    do
    {
	do
	{
	    nowtime = I_GetTime ();
	    tics = nowtime - wipestart;
            I_Sleep(1);
	} while (tics <= 0);
        
	wipestart = nowtime;
	done = wipe_ScreenWipe(wipe_Melt
			       , 0, 0, SCREENWIDTH, SCREENHEIGHT, tics);
	I_UpdateNoBlit ();
	M_Drawer ();                            // menu is drawn even on top of wipes
	I_FinishUpdate ();                      // page flip or blit buffer
    } while (!done);
}"""
PATCHES = [
    # The screen melt between scenes ran in a loop of its own until done, which a page cannot do (nothing shows until it
    # returns): it starts here and goes on a step a tick, in doomgeneric_Tick.
    ('d_main.c', WIPE_LOOP, """    axel_wipestart = I_GetTime () - 1;
    axel_wiping = 1;
}"""),
    ('d_main.c', 'void D_Display (void)\n{', 'static int axel_wiping, axel_wipestart;\n\nvoid D_Display (void)\n{'),
    ('d_main.c', 'void doomgeneric_Tick()\n{\n', """static boolean axel_wipe_step(void)
{
    int nowtime, tics;
    if (!axel_wiping) return false;
    nowtime = I_GetTime ();
    tics = nowtime - axel_wipestart;
    if (tics <= 0) return true;
    axel_wipestart = nowtime;
    if (wipe_ScreenWipe(wipe_Melt, 0, 0, SCREENWIDTH, SCREENHEIGHT, tics)) axel_wiping = 0;
    I_UpdateNoBlit ();
    M_Drawer ();
    I_FinishUpdate ();
    return true;
}

void doomgeneric_Tick()
{
    if (axel_wipe_step ()) return;
"""),
    # Sound comes from this port (DG_sound_module, played by the page), not SDL.
    ('i_sound.c', '#include <SDL_mixer.h>\n', ''),
]


def main():
    source, zig = pathlib.Path(sys.argv[1]).resolve(), pathlib.Path(sys.argv[2]).resolve()
    if not (source / 'd_main.c').exists():
        sys.exit('That folder has no d_main.c.')
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        for file in source.iterdir():
            if file.suffix in ('.c', '.h'):
                shutil.copy(file, work / file.name)
        for name, old, new in PATCHES:
            text = (work / name).read_text(encoding='latin-1')
            if text.count(old) != 1:
                sys.exit(f'{name} has changed: a patch no longer fits (doomgeneric {COMMIT[:12]} expected).')
            (work / name).write_text(text.replace(old, new), encoding='latin-1', newline='\n')
        files = [str(work / f'{name}.c') for name in SOURCES] + [str(HERE / 'doom' / 'doomgeneric_axel.c')]
        command = [str(zig), 'cc', '-target', 'wasm32-wasi', '-mexec-model=reactor', '-O2', '-s', '-w',
                   # File names in the game's error messages say doom/, not where this computer keeps it.
                   f'-ffile-prefix-map={work}=doom', f'-ffile-prefix-map={HERE / "doom"}=doom',
                   # The original 320 x 200, drawn larger by the page: a quarter of the work of 640 x 400.
                   '-DDOOMGENERIC_RESX=320', '-DDOOMGENERIC_RESY=200', '-DFEATURE_SOUND',
                   '-D_WASI_EMULATED_SIGNAL', '-D_WASI_EMULATED_PROCESS_CLOCKS',
                   '-I', str(work), *files, '-lwasi-emulated-signal', '-lwasi-emulated-process-clocks',
                   '-Wl,-z,stack-size=1048576', '-Wl,--initial-memory=33554432', '-o', str(OUT)]
        subprocess.run(command, check=True)
    print(f'{OUT} ({OUT.stat().st_size // 1024} KiB), doomgeneric {COMMIT[:12]}')


if __name__ == '__main__':
    main()
