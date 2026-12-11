// WebKit SPI the probe reads or drives. Probe only: none of this may ship in the app.
// The names are from WebKit's WKWebsiteDataStorePrivate.h; every call is guarded by
// respondsToSelector, so a runtime without one reports that instead of crashing.

#import <WebKit/WebKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface WKWebsiteDataStore (M2AProbeSPI)
@property (nonatomic, setter=_setResourceLoadStatisticsEnabled:) BOOL _resourceLoadStatisticsEnabled;
@property (nonatomic, setter=_setPersistedSites:) NSArray<NSURL *> *_persistedSites;
- (void)_setResourceLoadStatisticsTimeAdvanceForTesting:(NSTimeInterval)time completionHandler:(void (^)(void))completionHandler;
- (void)_processStatisticsAndDataRecords:(void (^)(void))completionHandler;
- (void)_logUserInteraction:(NSURL *)domain completionHandler:(void (^)(void))completionHandler;
- (void)_clearResourceLoadStatistics:(void (^)(void))completionHandler;
- (void)_appBoundDomains:(void (^)(NSArray<NSString *> *))completionHandler;
@end

NS_ASSUME_NONNULL_END
