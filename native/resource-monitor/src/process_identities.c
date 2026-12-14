// Read all four identity fields from the same Darwin kernel snapshot.
#include <errno.h>
#include <libproc.h>
#include <mach/mach.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/sysctl.h>

// Includes compressed memory and excludes clean shared pages, unlike resident size.
uint64_t t3_physical_footprint(int pid) {
    struct rusage_info_v2 usage;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) return 0;
    return usage.ri_phys_footprint;
}

typedef void (*identity_visitor)(void *, int, int, int, int64_t, const char *);

// Read macOS available memory via a single Mach syscall instead of spawning `/usr/bin/vm_stat`.
// Note: in XNU `vm_statistics64`, `free_count` already includes `speculative_count` (whereas the
// `vm_stat` CLI subtracts it when printing "Pages free"), so `free_count + inactive_count` matches
// `vm_stat`'s `free + inactive + speculative` without double-counting speculative pages.
int t3_macos_available_memory_bytes(uint64_t *out_bytes) {
    if (!out_bytes) return -1;
    mach_port_t host = mach_host_self();
    vm_size_t page_size = 0;
    if (host_page_size(host, &page_size) != KERN_SUCCESS || page_size == 0) {
        return -1;
    }
    vm_statistics64_data_t vm_stat;
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&vm_stat, &count) != KERN_SUCCESS) {
        return -1;
    }
    uint64_t available_pages = (uint64_t)vm_stat.free_count + (uint64_t)vm_stat.inactive_count;
    *out_bytes = available_pages * (uint64_t)page_size;
    return 0;
}

int t3_process_identities(void *context, identity_visitor visit) {
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL};
    for (int attempt = 0; attempt < 3; attempt++) {
        size_t len = 0;
        if (sysctl(mib, 3, NULL, &len, NULL, 0) != 0) return -1;
        len += 32 * sizeof(struct kinfo_proc); // Allow for forks between the two calls.
        struct kinfo_proc *rows = malloc(len);
        if (!rows) return -1;
        if (sysctl(mib, 3, rows, &len, NULL, 0) == 0) {
            for (size_t i = 0; i < len / sizeof(*rows); i++) {
                struct kinfo_proc *row = &rows[i];
                if (row->kp_proc.p_pid <= 0) continue;
                row->kp_proc.p_comm[sizeof(row->kp_proc.p_comm) - 1] = '\0';
                const struct timeval start = row->kp_proc.p_starttime;
                visit(context, row->kp_proc.p_pid, row->kp_eproc.e_ppid, row->kp_eproc.e_pgid,
                      (int64_t)start.tv_sec * 1000000 + start.tv_usec, row->kp_proc.p_comm);
            }
            free(rows);
            return 0;
        }
        int error = errno;
        free(rows);
        if (error != ENOMEM) break;
    }
    return -1;
}
