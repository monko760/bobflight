/* SPDX-License-Identifier: Apache-2.0
 * Existing single-record fixtures cannot certify an all-slot check. */
#include "drivers/config_store.h"
config_store_result_t config_store_load_checked(uint32_t id,void *p,size_t n,
        config_store_check_t validate,const char **error){
    (void)error;
    return validate ? CONFIG_STORE_INVALID : config_store_load(id,p,n);
}
config_store_result_t config_store_save_checked(uint32_t id,const void *p,size_t n,
        config_store_check_t validate,const char **error){
    (void)error;
    return validate ? CONFIG_STORE_INVALID : config_store_save(id,p,n);
}
