/*
 * Lets ntfs-3g read what OneDrive and other cloud folders of Windows keep on a drive. Windows marks
 * each of these files and folders, and without this part ntfs-3g shows all of them as broken links,
 * although most of their contents are on the drive. What is only on the internet stays such a link:
 * nobody may take a file for complete when a part of it is missing.
 *
 * ntfs-3g loads it for the tags 0x9000001a to 0x9000f01a. It only reads. See ../../docs/migration.md.
 */
#define FUSE_USE_VERSION 26

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <sys/stat.h>

#include <fuse.h>
#include <ntfs-3g/types.h>
#include <ntfs-3g/layout.h>
#include <ntfs-3g/attrib.h>
#include <ntfs-3g/dir.h>
#include <ntfs-3g/inode.h>
#include <ntfs-3g/plugin.h>
#include <ntfs-3g/runlist.h>

/* Offline, recall on open, recall on data access. Any of them says that something is missing. */
#define MISSING const_cpu_to_le32(0x00441000)
#define UNUSED __attribute__((unused))

static int is_folder(ntfs_inode *ni)
{
	return (ni->mrec->flags & MFT_RECORD_IS_DIRECTORY) != 0;
}

/* The marks can be old. A file with a hole is not complete either, whatever they say. */
static int has_hole(ntfs_attr *data)
{
	const runlist_element *run;

	if (!NAttrNonResident(data))
		return 0;
	if (ntfs_attr_map_whole_runlist(data))
		return 1;
	for (run = data->rl; run && run->length; run++)
		if (run->lcn == LCN_HOLE)
			return 1;
	return data->initialized_size < data->data_size;
}

static int cloud_getattr(ntfs_inode *ni, const REPARSE_POINT *reparse UNUSED, struct stat *about)
{
	ntfs_attr *data;
	int is_missing;

	if (ni->flags & MISSING)
		return -EREMOTE;
	if (is_folder(ni)) {
		about->st_mode = S_IFDIR | 0777;
		about->st_nlink = 1;
		return 0;
	}
	data = ntfs_attr_open(ni, AT_DATA, AT_UNNAMED, 0);
	if (!data)
		return -errno;
	is_missing = has_hole(data);
	about->st_mode = S_IFREG | 0777;
	about->st_size = data->data_size;
	about->st_blocks = (data->allocated_size + 511) >> 9;
	ntfs_attr_close(data);
	return is_missing ? -EREMOTE : 0;
}

static int cloud_open(ntfs_inode *ni, const REPARSE_POINT *reparse, struct fuse_file_info *file)
{
	struct stat about;

	if ((file->flags & O_ACCMODE) != O_RDONLY)
		return -EROFS;
	return cloud_getattr(ni, reparse, &about);
}

static int cloud_release(ntfs_inode *ni UNUSED, const REPARSE_POINT *reparse UNUSED, struct fuse_file_info *file UNUSED)
{
	return 0;
}

static int cloud_read(ntfs_inode *ni, const REPARSE_POINT *reparse UNUSED, char *to, size_t size, off_t at, struct fuse_file_info *file UNUSED)
{
	ntfs_attr *data;
	size_t done = 0;
	int problem = 0;

	data = ntfs_attr_open(ni, AT_DATA, AT_UNNAMED, 0);
	if (!data)
		return -errno;
	if (at >= data->data_size)
		size = 0;
	else if ((s64)size > data->data_size - at)
		size = data->data_size - at;
	while (done < size) {
		s64 part = ntfs_attr_pread(data, at + done, size - done, to + done);

		if (part <= 0) {
			problem = part < 0 && errno ? errno : EIO;
			break;
		}
		done += part;
	}
	ntfs_attr_close(data);
	return problem ? -problem : (int)done;
}

static int cloud_opendir(ntfs_inode *ni, const REPARSE_POINT *reparse, struct fuse_file_info *file)
{
	return is_folder(ni) ? cloud_open(ni, reparse, file) : -ENOTDIR;
}

static int cloud_readdir(ntfs_inode *ni, const REPARSE_POINT *reparse UNUSED, s64 *at, void *list, ntfs_filldir_t add, struct fuse_file_info *file UNUSED)
{
	return ntfs_readdir(ni, at, list, add) ? -errno : 0;
}

static const struct plugin_operations operations = {
	.getattr = cloud_getattr,
	.open = cloud_open,
	.release = cloud_release,
	.read = cloud_read,
	.opendir = cloud_opendir,
	.readdir = cloud_readdir,
};

const struct plugin_operations *init(le32 tag)
{
	/* The digit in the middle only counts the kinds of folders. */
	if ((tag & const_cpu_to_le32(0xffff0fff)) == const_cpu_to_le32(0x9000001a))
		return &operations;
	errno = EINVAL;
	return NULL;
}
