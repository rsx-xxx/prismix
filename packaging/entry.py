import multiprocessing
import sys

import prismix_bootstrap

if __name__ == "__main__":
    if "--selftest" not in sys.argv:
        prismix_bootstrap.boot()
    multiprocessing.freeze_support()
    from prismix.desktop import main

    main()
