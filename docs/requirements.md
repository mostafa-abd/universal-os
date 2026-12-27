# What a computer needs

Universal OS is for PCs and laptops with a 64-bit processor by Intel or AMD. The smallest computer that it is built for has 2 GB of memory and no graphics card.

> It has run in virtual computers only, not on a real one yet. So this page separates what was measured from what is a limit that we chose, and from what is known only from others.

## Check your computer

**In Windows, before you download anything.** Get [Check-Computer.cmd](../migration/windows/Check-Computer.cmd) (open the link, then "Download raw file") and double-click it. It needs Windows 8.1, 10 or 11, installs nothing, asks for no administrator, and sends nothing. The file has no signature of a company, so Windows can warn before it opens it. It is plain text: open it in Notepad to read what it does.

**From the USB stick.** Universal OS starts without touching the disk. Open System Settings › General › "Is this computer compatible?". The installer shows the same before it asks for a disk. This check is the surer one, because it sees which drivers really work.

Both use one table of rules, [system/data/fit.json](../system/data/fit.json), and say one of three things for each part: _works_, _works with limits_, or _does not fit_.

## What is needed

| Part      | Needed                                       | Better                         | Where the limit comes from                                                                                                                                                                  |
| --------- | -------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Processor | 64 bit by Intel or AMD (x86-64), with SSE3   | With SSE4.2, from about 2009   | The browser that draws the desktop asks for SSE3. Without SSE4.2, Android runs only 32-bit apps, and other apps may not start. The oldest one tried is of 2011                              |
| Memory    | 2 GB                                         | 4 GB                           | In a virtual computer with 2 GB, the system uses about 430 MB with the desktop open, and about 500 MB with 11 of its windows. The image also started with 1.5 GB. 2 GB is what we build for |
| Disk      | 16 GB, or as much free space next to Windows | 32 GB or more, on an SSD       | The installer refuses less than 16 GB. Everything else here is a judgement, not a measurement                                                                                               |
| Start     | BIOS, or UEFI with 64 bit                    |                                | Both were tried. A few small tablets have a UEFI with 32 bit, and there is no start program for it in the image                                                                             |
| Graphics  | Nothing special                              | Intel or AMD                   | Without a driver the processor draws the desktop. That is how it was tried so far                                                                                                           |
| Network   | None for installing                          | A cable or Wi-Fi with a driver | The system is complete on the stick. With a network, updates and drivers are loaded while it installs                                                                                       |
| USB stick | Larger than the image that you download      |                                | The first image had 570 MB. Later ones are larger                                                                                                                                           |

## Good to know

- **Secure Boot** can stay on. The start was tried with it, with the keys that every PC has. Drivers that are built on the computer, such as the one of NVIDIA, need one more step, and System Settings › Drivers explains it.
- **Wi-Fi.** Most parts by Intel, Qualcomm Atheros, Realtek and MediaTek have a free driver. Many by Broadcom, as in older laptops by Apple, HP and Dell, need a file that may not be on the image. It is loaded after your yes, over a cable or the USB cable of a phone. Very new parts need a newer kernel, which comes the same way.
- **NVIDIA.** The free driver shows the desktop, often slowly. For the cards that the driver of NVIDIA still supports, System Settings installs it.
- **A hard disk** instead of an SSD works, and starting and opening apps take longer. How much was not measured yet.
- **A worn disk.** The check reads what the disk says about itself. A disk that says it is failing should be replaced before anything is installed.
- **A battery** that holds less than half of what it held when it was new still works. Connect the charger while installing.

## For some apps

| What                       | Needs                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| Android apps               | 2 GB of memory, and a processor with SSSE3. Under 4 GB the Store warns that it will be slow |
| Android with Google Play   | A download of 1.4 GB, which takes 3.2 GB on the disk, and 5 GB of free space                |
| Windows programs with Wine | A download of about 1 GB, or 350 MB when another app already brought the same base          |

## Not possible

- 32-bit processors, and processors by ARM as in phones, a Raspberry Pi or a Mac with an Apple chip.
- Computers whose start is locked by the maker, so that no other system can start.
