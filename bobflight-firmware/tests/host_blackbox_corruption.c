/* SPDX-License-Identifier: Apache-2.0
 * Independent adversarial mount checks using the separate end-to-end fixture.
 * Rejection must precede writes, not merely leave a damaged volume dirty. */
#define main existing_card_fixture_test
#include "host_blackbox_card.c"
#undef main
static void reset(void){memset(stored,0,sizeof stored);count=delay=reads=writes=0;pending=writing=false;now=0;fixture();}
/* Inject changes between reads, outside the driver's write/readback window. */
static void settle(fatlog_t *f){
 for(unsigned i=0;i<100000 && f->phase!=FATLOG_READY && f->phase!=FATLOG_DONE && f->phase!=FATLOG_ERROR;i++){
  now+=10;
  fatlog_poll(f,now);
 }
 assert(!pending);
}

static bool changed_directory(unsigned kind){
 reset();
 uint8_t *root=sector(DATA_LBA), *entry=root+32, snapshot[512];
 fatlog_t file={0};
 fatlog_io_t io={NULL,CARD_SECTORS,read_begin,write_begin,poll};
 if(kind==1)entry[0]=0xe5;
 assert(fatlog_start(&file,&io,now));
 const char *reason;
 if(kind<2){
  /* Stop at the target reread after allocation, before publishing the log. */
  for(unsigned i=0;i<100000 && !(pending && !writing && pending_lba==DATA_LBA && writes);i++){
   now+=10;
   fatlog_poll(&file,now);
  }
  assert(pending && !writing && pending_lba==DATA_LBA && writes);
  entry[0]=kind==0?0xe5:0;
  if(kind==0){
   memcpy(entry+32,"OTHER   TXT",11);
   entry[32+11]=0x20;
  }
  reason="directory-slot-changed";
 }else{
  settle(&file);
  assert(file.phase==FATLOG_READY);
  uint8_t data[512]={42};
  assert(fatlog_write(&file,data,1,now));
  settle(&file);
  assert(file.phase==FATLOG_READY);
  if(kind==2)entry[11]|=1; /* read-only */
  if(kind==3)entry[11]=0x10; /* directory */
  if(kind==4)put32(entry+28,123);
  assert(fatlog_close(&file,now));
  reason="owned-directory-entry-changed";
 }
 memcpy(snapshot,root,512);
 unsigned before=writes;
 settle(&file);
 printf("change %u: %s, subsequent writes=%u, root intact=%d, neighbor intact=%d\n",
        kind,file.error?file.error:"accepted",writes-before,!memcmp(snapshot,root,512),!memcmp(snapshot+64,root+64,32));
 return file.phase==FATLOG_ERROR && file.error && !strcmp(file.error,reason) &&
        writes==before && !memcmp(snapshot,root,512) && !memcmp(keep_data,sector(DATA_LBA+32),512);
}

int main(void){
 const char *names[]={"mirror mismatch outside reserved status entries","FSInfo targets directory/data region","backup FSInfo targets FAT","root cluster outside volume","FAT too small for cluster count","BPB extends beyond MBR partition","cyclic root chain","invalid backup FSInfo","unsupported FAT version","mismatch in later allocation FAT sector"};
 for(unsigned kind=0;kind<10;kind++){
  reset();uint64_t capacity=CARD_SECTORS;
  if(kind==0)put32(sector(32+FAT_SECTORS)+4*4,0x0fffffff);
  if(kind==1)put16(sector(0)+48,DATA_LBA);
  if(kind==2)put16(sector(0)+50,31);
  if(kind==3)put32(sector(0)+44,CARD_SECTORS/32+100);
  if(kind==4){put32(sector(0)+36,1);memcpy(sector(33),sector(32),512);}
  if(kind==5){for(unsigned n=0;n<count;n++)stored[n].lba+=2048;uint8_t *m=sector(0);m[446]=0x80;m[450]=0x0c;put32(m+454,2048);put32(m+458,1000);put16(m+510,0xaa55);capacity+=2048;}
  if(kind==6){put32(sector(32)+8,3);put32(sector(32)+12,2);memcpy(sector(32+FAT_SECTORS),sector(32),512);}
  if(kind==7)put32(sector(7)+484,0);
  if(kind==8)put16(sector(0)+42,1);
  if(kind==9){put32(sector(1)+492,128);put32(sector(7)+492,128);put32(sector(33+FAT_SECTORS),0x0fffffff);}
  fatlog_t file={0};fatlog_io_t io={NULL,capacity,read_begin,write_begin,poll};
  assert(fatlog_start(&file,&io,now));
  for(unsigned n=0;n<100000&&file.phase!=FATLOG_READY&&file.phase!=FATLOG_ERROR;n++){now+=10;fatlog_poll(&file,now);}
  printf("%s: phase=%u reason=%s writes=%u\n",names[kind],file.phase,file.error?file.error:"none",writes);fflush(stdout);
  assert(file.phase==FATLOG_ERROR&&writes==0);
 }
 puts("PASS ten independent corruption cases refused before any card mutation");
 unsigned rejected=0;
 for(unsigned kind=0;kind<5;kind++)rejected+=changed_directory(kind);
 fflush(stdout);
 assert(rejected==5);
 puts("PASS five directory changes refused before further writes");
}
